//go:build js && wasm

package main

import (
	"math"
	"strings"
)

func init() {
	immediate["watchFormats"] = watchFormats
	operations["resolveQualities"] = resolveQualities
	operations["youtube"] = youtube
	operations["youtubeFetch"] = youtubeFetch
}

func watchFormats(a []value) any {
	response, id := a[0], text(a[1])
	details := field(response, "videoDetails")
	if str(field(response, "playabilityStatus"), "status") != "OK" || str(details, "videoId") != id ||
		yes(details, "isLive") || yes(details, "isUpcoming") || yes(details, "isPrivate") {
		return []any{}
	}
	formats := []any{}
	for _, key := range []string{"formats", "adaptiveFormats"} {
		for _, item := range list(get(response, "streamingData", key)) {
			if yes(field(item, "drmFamilies"), "length") || yes(item, "drmTrackType") || str(item, "type") == "FORMAT_STREAM_TYPE_OTF" {
				continue
			}
			url := mediaURL("video", str(item, "url"), undef)
			if url == "" {
				continue
			}
			mime := str(item, "mimeType")
			formats = append(formats, object{
				"url": url, "content_length": item.Get("contentLength"),
				"mime_type": mime, "quality_label": item.Get("qualityLabel"),
				"height": item.Get("height"), "bitrate": item.Get("bitrate"), "fps": item.Get("fps"),
				"has_video": strings.HasPrefix(mime, "video/"),
				"has_audio": strings.HasPrefix(mime, "audio/") || yes(item, "audioQuality") || yes(item, "audioChannels"),
				"is_drc":    item.Get("isDrc"), "is_original": get(item, "audioTrack", "audioIsDefault"),
			})
		}
	}
	return formats
}

// Без известного размера нельзя заранее проверить общий лимит двух дорожек.
func probeSize(url string) float64 {
	request := func(options object) value {
		options["credentials"] = "omit"
		options["redirect"] = "error"
		options["signal"] = timeout(4000)
		return wait(global, "fetch", url, options)
	}
	head := request(object{"method": "HEAD"})
	size := decimal(header(head, "content-length"))
	switch num(head, "status") {
	case 200:
		if size > 0 {
			return size
		}
	case 405:
	default:
		return 0
	}
	response := request(object{"headers": object{"Range": "bytes=0-0"}})
	if body := response.Get("body"); body.Truthy() {
		wait(body, "cancel")
	}
	if num(response, "status") != 206 {
		return 0
	}
	raw, ok := strings.CutPrefix(strings.ToLower(header(response, "content-range")), "bytes 0-0/")
	if !ok || !trackID.MatchString(raw) {
		return 0
	}
	return decimal(raw)
}

func resolveQualities(a []value) any {
	items := list(a[0])
	sizes := make([]float64, len(items))
	var unknown []int
	for i, item := range items {
		if yes(field(item, "drm_families"), "length") || yes(item, "drm_track_type") || yes(item, "is_type_otf") {
			continue
		}
		url := mediaURL("video", str(item, "url"), undef)
		if url == "" {
			continue
		}
		size := num(item, "content_length")
		if size <= 0 {
			size = number(makeJS("URL", url).Get("searchParams").Call("get", "clen"))
		}
		if size > 0 {
			sizes[i] = size
		} else {
			unknown = append(unknown, i)
		}
	}
	parallel(len(unknown), 4, func(n int) {
		i := unknown[n]
		ignore(func() { sizes[i] = probeSize(str(items[i], "url")) })
	}, func(value) {})
	available := []any{}
	for i, size := range sizes {
		if size > 0 && size < 1<<53 && math.Trunc(size) == size {
			available = append(available, merge(items[i], object{"content_length": size}))
		}
	}
	return qualities([]value{val(available)})
}

func youtubeFetch(a []value) any {
	request := makeJS("Request", a[0], a[1])
	url := checked("youtube", str(request, "url"))
	player := str(makeJS("URL", url), "pathname") == "/youtubei/v1/player"
	var body value
	if player {
		body = wait(request.Call("clone"), "text")
	}
	response := wait(global, "fetch", request, object{"credentials": "omit", "signal": timeout(45000)})
	checked("youtube", first(str(response, "url"), url))
	if !player || num(response, "status") != 403 {
		return response
	}
	id := str(global.Get("JSON").Call("parse", body), "videoId")
	if !videoID.MatchString(id) || id != session.id {
		panic("YouTube вернул неверные данные видео.")
	}
	reply := session.proxy(object{"body": body, "headers": global.Get("Object").Call("fromEntries", request.Get("headers"))})
	return makeJS("Response", reply.Get("body"), object{"status": reply.Get("status"), "headers": object{"content-type": "application/json"}})
}

// Состояние ограничено одним Web Worker. При закрытии страницы исчезает
// вместе с ним, включая временные ссылки на дорожки.
type videoSession struct {
	id, title string
	adapter   value
	choices   []value
	busy      bool
}

var session videoSession

func (s *videoSession) send(kind string, fields object) {
	fields["type"] = kind
	s.adapter.Call("send", fields)
}

func (s *videoSession) status(message string, percent any) {
	s.send("status", object{"message": message, "percent": percent})
}

func (s *videoSession) proxy(fields object) value {
	fields["videoId"] = s.id
	fields["type"] = "proxy"
	return wait(s.adapter, "request", fields)
}

func (s *videoSession) analyze(message value) {
	s.choices = nil
	s.id = youtubeID([]value{message.Get("url")}).(string)
	page := message.Get("response")
	s.title = first(str(field(page, "videoDetails"), "title"), "YouTube")
	formats := watchFormats([]value{page, val(s.id)}).([]any)
	heights := []any{}
	for _, height := range list(field(page, "playerHeights")) {
		heights = append(heights, height)
	}
	if str(message, "type") == "analyze" {
		s.status("Получаю доступные качества YouTube…", 0)
		info := wait(s.adapter, "info", s.id)
		basic, status := info.Get("basic_info"), info.Get("playability_status")
		if yes(basic, "is_live") || yes(basic, "is_upcoming") {
			panic("Прямые эфиры пока не поддерживаются.")
		}
		reason := str(status, "reason")
		if str(status, "status") == "LOGIN_REQUIRED" || strings.Contains(strings.ToLower(reason), "not a bot") {
			if !page.Truthy() {
				s.send("verify", object{"message": "Открой ролик на YouTube, пройди проверку и оставь вкладку открытой."})
				return
			}
		} else {
			if str(status, "status") != "OK" {
				panic(first(reason, "Видео недоступно."))
			}
			s.title = first(str(basic, "title"), s.title)
			for _, key := range []string{"formats", "adaptive_formats"} {
				for _, f := range list(get(info, "streaming_data", key)) {
					formats = append(formats, f)
					if key == "adaptive_formats" {
						heights = append(heights, format{original: f}.height())
					}
				}
			}
		}
	} else if !page.Truthy() {
		s.send("verify", object{"message": "Открой этот ролик на YouTube и повтори проверку."})
		return
	}
	choices := val(resolveQualities([]value{val(formats)}))
	menu := qualityMenu([]value{choices, val(heights), field(page, "canPlayHD")})
	for _, row := range list(val(menu)) {
		if !yes(row, "playerOnly") {
			s.choices = list(choices)
			s.send("qualities", object{"videoId": s.id, "title": s.title, "choices": menu})
			return
		}
	}
	panic("YouTube не предоставил прямые потоки со звуком для этого ролика.")
}

func youtube(a []value) any {
	if session.busy {
		return nil
	}
	session.busy = true
	defer func() { session.busy = false }()
	session.adapter = a[1]
	message := a[0]
	switch str(message, "type") {
	case "analyze", "watch":
		session.analyze(message)
	case "download":
		session.download(str(message, "key"))
	}
	return nil
}
