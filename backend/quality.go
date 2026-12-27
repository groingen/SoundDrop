//go:build js && wasm

package main

import (
	"cmp"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"syscall/js"
)

const maxVideoBytes = 3_000_000_000

var ratePattern = regexp.MustCompile(`([0-9]+)k`)

func selectTrack(args []value) any {
	track := args[0]
	if text(track.Get("kind")) != "track" {
		panic("Эта ссылка не ведёт на отдельный трек.")
	}
	if text(track.Get("policy")) == "BLOCK" {
		panic("SoundCloud ограничил доступ к треку в твоём регионе.")
	}
	type stream struct {
		media value
		score int
	}
	var streams []stream
	for _, item := range list(field(track.Get("media"), "transcodings")) {
		preset := text(item.Get("preset"))
		protocol := text(field(item.Get("format"), "protocol"))
		preview := item.Get("snipped").Truthy() || strings.Contains(text(item.Get("url")), "preview")
		if preview || strings.HasPrefix(preset, "abr") {
			continue
		}
		if protocol != "hls" && protocol != "progressive" {
			continue
		}
		if !strings.Contains(preset, "aac") && !strings.Contains(preset, "mp3") {
			continue
		}
		score := 0
		if match := ratePattern.FindStringSubmatch(preset); match != nil {
			score, _ = strconv.Atoi(match[1])
		}
		if strings.HasPrefix(preset, "aac") {
			score += 1000
		}
		streams = append(streams, stream{item, score})
	}
	if len(streams) == 0 {
		panic("Полная открытая версия трека недоступна. Превью и защищённые потоки не скачиваются.")
	}
	slices.SortStableFunc(streams, func(a, b stream) int { return cmp.Compare(b.score, a.score) })
	media := make([]any, len(streams))
	for i, s := range streams {
		media[i] = s.media
	}
	return object{"track": track, "media": media}
}

type format struct {
	original           value
	size, bitrate, fps float64
	hasVideo, hasAudio bool
	mime               string
}

func (f format) height() int {
	label := text(f.original.Get("quality_label"))
	if prefix, _, ok := strings.Cut(label, "p"); ok {
		if height, err := strconv.Atoi(prefix); err == nil {
			return height
		}
	}
	return int(number(f.original.Get("height")))
}

// Веса задают порядок предпочтений. Сначала оригинальная дорожка,
// затем совместимый контейнер, при прочих равных выигрывает битрейт.
func (f format) audioScore() float64 {
	score := f.bitrate
	if f.original.Get("is_original").Truthy() || field(f.original.Get("audio_track"), "audio_is_default").Truthy() {
		score += 1e9
	}
	if strings.Contains(f.mime, "mp4") {
		score += 1e8
	}
	return score
}

func (f format) videoScore() float64 {
	score := f.bitrate + f.fps*1e7
	if strings.Contains(f.mime, "avc1") {
		score += 1e12
	}
	if strings.Contains(f.mime, "mp4") {
		score += 1e11
	}
	return score
}

func readFormats(items value) []format {
	var formats []format
	for _, item := range list(items) {
		protected := field(item.Get("drm_families"), "length").Truthy() || item.Get("drm_track_type").Truthy()
		if protected || !item.Get("url").Truthy() || item.Get("is_type_otf").Truthy() {
			continue
		}
		size := number(item.Get("content_length"))
		if size <= 0 || size >= 1<<53 || math.Trunc(size) != size {
			continue
		}
		formats = append(formats, format{
			original: item, size: size, bitrate: number(item.Get("bitrate")), fps: number(item.Get("fps")),
			hasVideo: item.Get("has_video").Truthy(), hasAudio: item.Get("has_audio").Truthy(), mime: text(item.Get("mime_type")),
		})
	}
	return formats
}

// Если отдельной дорожки нет, звук можно взять из самого маленького
// ролика со звуком. Это уменьшает объём второй загрузки.
func chooseAudio(formats []format) *format {
	var best, combined *format
	for i := range formats {
		f := &formats[i]
		if !f.hasAudio || f.original.Get("is_drc").Truthy() {
			continue
		}
		if f.hasVideo {
			if combined == nil || f.size < combined.size {
				combined = f
			}
		} else if best == nil || f.audioScore() > best.audioScore() {
			best = f
		}
	}
	if best != nil {
		return best
	}
	return combined
}

type choice struct {
	video format
	audio value
	size  float64
}

func (c choice) betterThan(other choice) bool {
	fits := c.size <= maxVideoBytes
	if fits != (other.size <= maxVideoBytes) {
		return fits
	}
	return c.video.videoScore() > other.video.videoScore()
}

func qualities(args []value) any {
	formats := readFormats(args[0])
	audio := chooseAudio(formats)
	best := make(map[int]choice)
	var heights []int
	for _, video := range formats {
		if !video.hasVideo || !video.hasAudio && audio == nil {
			continue
		}
		height := video.height()
		if height <= 0 {
			continue
		}
		candidate := choice{video, js.Null(), video.size}
		if !video.hasAudio {
			candidate.audio = audio.original
			candidate.size += audio.size
		}
		if old, ok := best[height]; !ok {
			heights = append(heights, height)
		} else if !candidate.betterThan(old) {
			continue
		}
		best[height] = candidate
	}
	slices.Sort(heights)
	slices.Reverse(heights)
	options := make([]any, 0, len(heights))
	for i, h := range heights {
		c := best[h]
		label := strconv.Itoa(h) + "p"
		if c.video.fps > 30 {
			label += " · " + strconv.FormatFloat(c.video.fps, 'f', -1, 64) + " fps"
		}
		ext := "mp4"
		if c.audio.IsNull() && strings.Contains(c.video.mime, "webm") {
			ext = "webm"
		}
		options = append(options, object{
			"key":    strconv.Itoa(i),
			"label":  label,
			"ext":    ext,
			"height": h,
			"bytes":  c.size,
			"video":  c.video.original,
			"audio":  c.audio,
		})
	}
	return options
}

func qualityMenu(args []value) any {
	menu := []object{}
	seen := map[int]bool{}
	for _, item := range list(args[0]) {
		height := item.Get("height").Int()
		seen[height] = true
		menu = append(menu, object{
			"height":   height,
			"key":      item.Get("key"),
			"label":    item.Get("label"),
			"bytes":    item.Get("bytes"),
			"ext":      item.Get("ext"),
			"tooLarge": number(item.Get("bytes")) > maxVideoBytes,
		})
	}
	for _, item := range list(args[1]) {
		if item.Type() != js.TypeNumber || !js.Global().Get("Number").Call("isSafeInteger", item).Bool() {
			continue
		}
		h := item.Int()
		if h <= 0 || seen[h] {
			continue
		}
		seen[h] = true
		row := object{
			"height": h,
			"key":    "player-" + strconv.Itoa(h),
			"label":  strconv.Itoa(h) + "p",
		}
		if args[2].Truthy() && h == 1080 {
			row["fromPlayer"] = true
			row["ext"] = "mp4"
		} else {
			row["playerOnly"] = true
		}
		menu = append(menu, row)
	}
	slices.SortStableFunc(menu, func(a, b object) int { return cmp.Compare(b["height"].(int), a["height"].(int)) })
	result := make([]any, len(menu))
	for i, row := range menu {
		result[i] = row
	}
	return result
}
