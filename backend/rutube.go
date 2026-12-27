//go:build js && wasm

package main

import (
	"math"
	"strings"
)

const rutubeLimit = 2_000_000_000

func init() {
	operations["rutubeFetch"] = func(a []value) any { return rutubeFetch(a[0], a[1], a[2]) }
	operations["inspectRutube"] = inspectRutube
	operations["saveRutube"] = saveRutube
	operations["rutubePart"] = rutubePart
	operations["writePart"] = func(a []value) any {
		writer, signal, state, chunk := a[0], a[1], a[2], a[3]
		aborted(signal)
		next := num(state, "bytes") + num(chunk, "byteLength")
		if next > rutubeLimit {
			raise(a[4].New())
		}
		wait(writer, "write", chunk)
		state.Set("bytes", next)
		return nil
	}
	immediate["retryDelay"] = func(a []value) any {
		n := number(a[0])
		if yes(a[2], "aborted") || n >= 2 || !retryable(a[1]) {
			return nil
		}
		return 0.5 * (n + 1)
	}
}

func rutubeFetch(input, options, signal value) value {
	request := makeJS("Request", input, options)
	url := checked("rutube", str(request, "url"))
	response := wait(global, "fetch", request, object{
		"credentials": "omit", "signal": timeout(90000, request.Get("signal"), signal),
	})
	checked("rutube", first(str(response, "url"), url))
	if !yes(response, "ok") {
		raise(httpError("Rutube", response.Get("status").Int()))
	}
	return response
}

func inspectRutube(a []value) any {
	url := rutubeLink(a).(string)
	id := strings.TrimSuffix(strings.TrimPrefix(url, "https://rutube.ru/video/"), "/")
	response := rutubeFetch(val("https://rutube.ru/api/play/options/"+id+"/?format=json"), undef, a[1])
	info := wait(response, "json")
	balancer := info.Get("video_balancer")
	master := first(str(balancer, "m3u8"), str(balancer, "default"))
	if master == "" {
		panic("Rutube не отдал список качеств для этого видео.")
	}
	playlist := rutubeFetch(val(checked("rutube", master)), undef, a[1])
	base := first(str(playlist, "url"), master)
	variants := videoVariants([]value{wait(playlist, "text"), val(base), info.Get("duration")}).([]any)
	if len(variants) == 0 {
		panic("Не нашлось доступных качеств Rutube.")
	}
	return object{"thumbnail": info.Get("thumbnail_url"), "title": first(str(info, "title"), "Видео Rutube"), "variants": variants}
}

func rutubePart(a []value) any {
	request := makeJS("Request", a[0], a[1])
	signal, state := a[2], a[3]
	aborted(signal)
	url := checked("rutube", str(request, "url"))
	if str(state, "top") == url && yes(state, "first") {
		state.Set("first", false)
		return makeJS("Response", state.Get("text"), object{"headers": object{"content-type": "application/vnd.apple.mpegurl"}})
	}
	r := rutubeFetch(request, undef, signal)
	if strings.HasSuffix(str(makeJS("URL", url), "pathname"), ".m3u8") || strings.Contains(strings.ToLower(header(r, "content-type")), "mpegurl") {
		checkVideo([]value{wait(r.Call("clone"), "text")})
	}
	return r
}

func saveRutube(a []value) any {
	variant, title, writer, signal, progress, adapter := a[0], a[1], a[2], a[3], a[4], a[5]
	var last value
	for _, source := range list(variant.Get("sources")) {
		aborted(signal)
		target := adapter.Call("diskTarget", writer, signal)
		err := attempt(func() {
			response := rutubeFetch(source.Get("url"), undef, signal)
			body := wait(response, "text")
			checkVideo([]value{body})
			top := first(str(response, "url"), str(source, "url"))
			if yes(source, "master") {
				top = str(makeJS("URL", "/__sounddrop__/selected.m3u8", source.Get("url")), "href")
				body = source.Get("master")
			}
			wait(adapter, "convert", object{"top": top, "text": body, "first": true}, title, target, signal, progress)
			aborted(signal)
			if math.Trunc(number(target.Call("bytes"))) == 0 {
				panic("Rutube не передал данные видео.")
			}
		})
		if !err.Truthy() {
			return target.Call("bytes")
		}
		// После первой записи менять зеркало нельзя: получатся два MP4 подряд.
		if failure := target.Call("failure"); failure.Truthy() {
			raise(failure)
		}
		if yes(signal, "aborted") || target.Call("bytes").Truthy() {
			raise(err)
		}
		last = err
	}
	if last.Truthy() {
		raise(last)
	}
	panic("Не удалось открыть видеопоток Rutube.")
}
