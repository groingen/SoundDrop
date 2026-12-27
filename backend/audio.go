//go:build js && wasm

package main

import (
	"math"
	"strings"
	"sync"
)

const maxAudioBytes = 220 << 20

func init() {
	operations["fetchAudio"] = func(a []value) any { return fetchAudio(a[0], text(a[1]), a[2], a[3], a[4]) }
	operations["readAudio"] = func(a []value) any {
		source, signal, progress := a[0], a[1], a[2]
		var last, result value
		for _, media := range list(source.Get("media")) {
			last = attempt(func() {
				result = fetchAudio(media, clientID, get(source, "track", "track_authorization"), signal, progress)
			})
			if !last.Truthy() {
				return result
			}
			aborted(signal)
		}
		if last.Truthy() {
			raise(last)
		}
		panic("Нет доступной аудиодорожки.")
	}
}

func audioLimit(size int) {
	if size > maxAudioBytes {
		panic("Трек больше 220 МБ. Для этой версии он слишком большой.")
	}
}

func fetchAudio(media value, client string, authorization, signal, progress value) value {
	address := withParams(checked("audio", str(media, "url")), map[string]string{
		"client_id": client, "track_authorization": text(authorization),
	})
	stream := soundRequest(address, signal, undef, 2).json()
	url := checked("audio", str(stream, "url"))
	mp3 := strings.HasPrefix(str(media, "preset"), "mp3")
	mime, ext := "audio/mp4", "m4a"
	if mp3 {
		mime, ext = "audio/mpeg", "mp3"
	}
	var chunks []any
	if str(field(media, "format"), "protocol") == "progressive" {
		data := soundRequest(url, signal, undef, 2).bytes
		audioLimit(data.Length())
		chunks = []any{data}
		progress.Invoke(100)
	} else {
		chunks = readSegments(url, mp3, signal, progress)
	}
	return val(object{"blob": makeJS("Blob", chunks, object{"type": mime}), "ext": ext})
}

func readSegments(url string, mp3 bool, signal, progress value) []any {
	var playlist value
	for depth := 0; depth < 4; depth++ {
		response := soundRequest(url, signal, undef, 2)
		playlist = val(audioPlaylist([]value{response.body(), val(url)}))
		variants := playlist.Get("variants")
		if variants.Length() == 0 {
			break
		}
		url = str(variants.Index(0), "url")
	}
	if playlist.Get("variants").Length() != 0 {
		panic("Слишком много вложенных списков аудио.")
	}
	if !mp3 && !yes(playlist, "fragmented") {
		panic("Этот старый AAC-поток пока не поддерживается.")
	}
	parts := list(playlist.Get("parts"))
	chunks := make([]any, len(parts))
	stop := makeJS("AbortController")
	combined := stop.Get("signal")
	if signal.Truthy() {
		combined = global.Get("AbortSignal").Call("any", []any{signal, combined})
	}
	var mu sync.Mutex
	complete, total := 0, 0
	// Скачиваем три фрагмента одновременно, но в Blob укладываем по номеру.
	parallel(len(parts), 3, func(i int) {
		part := parts[i]
		headers := undef
		if yes(part, "range") {
			headers = val(object{"Range": part.Get("range")})
		}
		response := soundRequest(str(part, "url"), combined, headers, 2)
		if headers.Truthy() && (response.status != 206 || float64(response.bytes.Length()) != num(part, "length")) {
			panic("Сервер вернул неверный диапазон аудио.")
		}
		mu.Lock()
		defer mu.Unlock()
		total += response.bytes.Length()
		audioLimit(total)
		chunks[i] = response.bytes
		complete++
		progress.Invoke(math.Round(100 * float64(complete) / float64(len(parts))))
	}, func(err value) { stop.Call("abort", err) })
	return chunks
}
