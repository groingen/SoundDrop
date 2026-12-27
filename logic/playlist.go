//go:build js && wasm

package main

import (
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall/js"
)

// В CODECS и NAME бывают запятые внутри кавычек, поэтому Split здесь не подходит.
var attribute = regexp.MustCompile(`([A-Z0-9-]+)=("[^"]*"|[^,]*)`)
var captions = regexp.MustCompile(`,?(SUBTITLES|CLOSED-CAPTIONS)="[^"]*"`)
var audioURI = regexp.MustCompile(`URI="[^"]*"`)

func attributes(line string) map[string]string {
	result := make(map[string]string)
	for _, pair := range attribute.FindAllStringSubmatch(line, -1) {
		result[pair[1]] = strings.TrimSpace(strings.Trim(pair[2], "\""))
	}
	return result
}

func decimal(s string) float64 {
	n, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(n) || math.IsInf(n, 0) {
		return 0
	}
	return n
}

func manifest(raw string, video bool) (rows []string, finished bool) {
	hasSegments := false
	for _, line := range strings.Split(strings.TrimPrefix(raw, "\ufeff"), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		rows = append(rows, line)
		if strings.HasPrefix(line, "#EXT-X-KEY:") || strings.HasPrefix(line, "#EXT-X-SESSION-KEY:") {
			if attributes(line)["METHOD"] != "NONE" {
				if video {
					panic("Этот поток Rutube защищён.")
				}
				panic("Этот поток защищён. Он не поддерживается.")
			}
		}
		hasSegments = hasSegments || strings.HasPrefix(line, "#EXTINF:")
		finished = finished || line == "#EXT-X-ENDLIST"
	}
	if len(rows) == 0 || rows[0] != "#EXTM3U" {
		if video {
			panic("Rutube вернул некорректный список видеопотоков.")
		}
		panic("SoundCloud вернул некорректный список аудиофрагментов.")
	}
	if video && hasSegments && !finished {
		panic("Для скачивания нужна завершённая запись, а не прямой эфир.")
	}
	return
}

func byteCount(raw string) int64 {
	n, err := strconv.ParseUint(raw, 10, 53)
	if err != nil {
		panic("Некорректный диапазон аудиофрагмента.")
	}
	return int64(n)
}

func audioPlaylist(args []value) any {
	rows, finished := manifest(text(args[0]), false)
	resolve := func(uri string) string {
		url := mediaURL("audio", uri, args[1])
		if url == "" {
			panic("Ссылка ведёт за пределы серверов SoundCloud.")
		}
		return url
	}
	parts, variants := []any{}, []any{}
	var previous, initURL string
	var length, start, end int64
	for i, line := range rows {
		switch {
		case strings.HasPrefix(line, "#EXT-X-STREAM-INF:"):
			if i+1 < len(rows) && !strings.HasPrefix(rows[i+1], "#") {
				variants = append(variants, object{
					"url":       resolve(rows[i+1]),
					"bandwidth": decimal(attributes(line)["BANDWIDTH"]),
				})
			}

		case strings.HasPrefix(line, "#EXT-X-MAP:"):
			attr := attributes(line)
			if attr["URI"] == "" || strings.Contains(line, "BYTERANGE=") {
				panic("Необычный формат инициализации аудио.")
			}
			if url := resolve(attr["URI"]); url != initURL {
				initURL = url
				parts = append(parts, object{"url": url, "init": true})
			}

		case strings.HasPrefix(line, "#EXT-X-BYTERANGE:"):
			size, offset, explicit := strings.Cut(strings.TrimPrefix(line, "#EXT-X-BYTERANGE:"), "@")
			length = byteCount(size)
			if length == 0 {
				panic("Некорректный диапазон аудиофрагмента.")
			}
			start = -1
			if explicit {
				start = byteCount(offset)
			}
		case strings.HasPrefix(line, "#") || strings.HasPrefix(rows[i-1], "#EXT-X-STREAM-INF:"):
			continue
		default:
			url := resolve(line)
			part := object{"url": url}
			if length > 0 {
				// Без @offset следующий фрагмент должен продолжать тот же файл.
				if start < 0 {
					if url != previous {
						panic("Не указан начальный диапазон аудиофрагмента.")
					}
					start = end
				}
				end = start + length
				part["range"] = fmt.Sprintf("bytes=%d-%d", start, end-1)
				part["length"] = length
				length = 0
			}
			previous = url
			parts = append(parts, part)
		}
	}
	if len(variants) > 0 {
		sort.SliceStable(variants, func(i, j int) bool {
			return variants[i].(object)["bandwidth"].(float64) > variants[j].(object)["bandwidth"].(float64)
		})
		return object{"parts": []any{}, "variants": variants, "fragmented": false}
	}
	if !finished {
		panic("Прямые эфиры не поддерживаются. Нужен законченный трек.")
	}
	if len(parts) == 0 || len(parts) > 12000 {
		panic("Список аудиофрагментов пуст или слишком большой.")
	}
	return object{"parts": parts, "variants": variants, "fragmented": initURL != ""}
}

func checkVideo(args []value) any {
	rows, _ := manifest(text(args[0]), true)
	result := make([]any, len(rows))
	for i, line := range rows {
		result[i] = line
	}
	return result
}

type rendition struct {
	height         int
	fps, bandwidth float64
	label          string
	sources        []any
	seen           map[string]bool
}

func audioGroup(lines []string, base value) []string {
	result := []string{"#EXTM3U"}
	for _, line := range lines {
		if uri := attributes(line)["URI"]; uri != "" {
			url := mediaURL("rutube", uri, base)
			if url == "" {
				panic("Rutube указал неподдерживаемый адрес видеопотока.")
			}
			line = audioURI.ReplaceAllStringFunc(line, func(string) string { return `URI="` + url + `"` })
		}
		result = append(result, line)
	}
	return result
}

func videoVariants(args []value) any {
	rows, finished := manifest(text(args[0]), true)
	base, duration := args[1], number(args[2])
	audio := make(map[string][]string)
	for _, line := range rows {
		if strings.HasPrefix(line, "#EXT-X-MEDIA:") {
			attr := attributes(line)
			if attr["TYPE"] == "AUDIO" {
				id := attr["GROUP-ID"]
				audio[id] = append(audio[id], line)
			}
		}
	}
	groups := make(map[string]*rendition)
	var choices []*rendition
	for i, line := range rows {
		if !strings.HasPrefix(line, "#EXT-X-STREAM-INF:") || i+1 >= len(rows) || strings.HasPrefix(rows[i+1], "#") {
			continue
		}
		attr := attributes(line)
		_, size, _ := strings.Cut(attr["RESOLUTION"], "x")
		height, _ := strconv.Atoi(size)
		url := mediaURL("rutube", rows[i+1], base)
		if height <= 0 || url == "" {
			continue
		}
		fps := decimal(attr["FRAME-RATE"])
		bitrate := decimal(attr["AVERAGE-BANDWIDTH"])
		if bitrate == 0 {
			bitrate = decimal(attr["BANDWIDTH"])
		}
		label := strconv.Itoa(height) + "p"
		if fps > 30 {
			label += fmt.Sprintf(" · %.0f fps", math.Round(fps))
		}
		group := groups[label]
		if group == nil {
			group = &rendition{height: height, fps: fps, label: label}
			groups[label] = group
			choices = append(choices, group)
		}
		// Одинаковый битрейт у разных серверов означает запасные адреса.
		if group.seen == nil || bitrate > group.bandwidth {
			group.bandwidth = bitrate
			group.seen = make(map[string]bool)
			group.sources = nil
		}
		if bitrate < group.bandwidth || group.seen[url] {
			continue
		}
		group.seen[url] = true
		master := ""
		if tracks := audio[attr["AUDIO"]]; len(tracks) > 0 {
			header := audioGroup(tracks, base)
			master = strings.Join(append(header, captions.ReplaceAllString(line, ""), url, ""), "\n")
		}
		group.sources = append(group.sources, object{"url": url, "master": master})
	}
	if len(choices) == 0 && finished {
		url := trustedLink([]value{js.ValueOf("rutube"), base, js.Undefined()})
		return []any{object{"label": "Исходное качество", "height": 0, "estimate": nil, "sources": []any{object{"url": url}}}}
	}
	sort.SliceStable(choices, func(i, j int) bool {
		a, b := choices[i], choices[j]
		if a.height == b.height {
			return a.fps > b.fps
		}
		return a.height > b.height
	})
	result := make([]any, 0, len(choices))
	for _, group := range choices {
		var estimate any
		if duration > 0 && group.bandwidth > 0 {
			estimate = math.Round(duration * group.bandwidth / 8)
		}
		result = append(result, object{
			"label":     group.label,
			"height":    group.height,
			"fps":       group.fps,
			"bandwidth": group.bandwidth,
			"estimate":  estimate,
			"sources":   group.sources,
		})
	}
	return result
}
