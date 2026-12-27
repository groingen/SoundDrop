//go:build js && wasm

package main

import (
	"encoding/base64"
	"fmt"
	"math"
)

const blockSize = 4 << 20
const memoryThreshold = 450 << 20

func init() {
	operations["streamVideo"] = streamVideo
	operations["range"] = func(a []value) any { return session.readRange(a[0], int64(number(a[1])), int64(number(a[2]))) }
	immediate["limits"] = func([]value) any {
		return object{"video": maxVideoBytes, "memory": memoryThreshold, "block": blockSize, "rutube": rutubeLimit}
	}
}

func mediaSize(track value) int64 {
	size := num(track, "content_length")
	if size <= 0 || size != math.Trunc(size) {
		panic("Неизвестный размер потока.")
	}
	if size > maxVideoBytes {
		panic("Лимит YouTube — 3 ГБ.")
	}
	return int64(size)
}

func combinedSize(choice value) int64 {
	total := mediaSize(choice.Get("video"))
	if yes(choice, "audio") {
		total += mediaSize(choice.Get("audio"))
	}
	if total > maxVideoBytes {
		panic("Лимит YouTube — 3 ГБ.")
	}
	return total
}

// Правая граница HTTP включается в диапазон. int64 нужен для файлов
// больше 2 ГБ, даже если на текущей платформе int имеет другой размер.
func blocks(size int64, read func(int64, int64)) {
	for start := int64(0); start < size; start += blockSize {
		read(start, min(size, start+blockSize)-1)
	}
}

func streamVideo(a []value) any {
	choice, read, write, mux := a[0], a[1], a[2], a[3]
	total := combinedSize(choice)
	if yes(choice, "audio") {
		return invoke(mux, choice, read, write)
	}
	blocks(total, func(start, end int64) {
		chunk := invoke(read, choice.Get("video"), start, end)
		invoke(write, chunk)
	})
	return nil
}

func (s *videoSession) pageRange(url string, start, end int64) value {
	data := makeJS("Uint8Array", end-start+1)
	for offset := start; offset <= end; offset += 1 << 20 {
		last := min(end, offset+(1<<20)-1)
		reply := s.proxy(object{"mediaURL": url, "range": fmt.Sprintf("bytes=%d-%d", offset, last)})
		if num(reply, "status") != 206 {
			panic("YouTube отклонил фрагмент видео. Попробуй другое качество.")
		}
		part, err := base64.StdEncoding.DecodeString(str(reply, "data"))
		if err != nil || int64(len(part)) != last-offset+1 {
			panic("Фрагмент видео получен не полностью.")
		}
		data.Call("set", bytesToJS(part), offset-start)
	}
	return data
}

func (s *videoSession) readRange(track value, start, end int64) value {
	size := mediaSize(track)
	if start < 0 || end >= size || end < start || end-start >= blockSize {
		panic("Неверный диапазон видео.")
	}
	url := checked("video", str(track, "url"))
	for try := 0; ; try++ {
		response := wait(global, "fetch", url, object{
			"credentials": "omit", "signal": timeout(60000),
			"headers": object{"Range": fmt.Sprintf("bytes=%d-%d", start, end)},
		})
		checked("video", first(str(response, "url"), url))
		status := response.Get("status").Int()
		switch status {
		case 403:
			return s.pageRange(url, start, end)
		case 401, 410:
			panic("Ссылка на видео устарела. Проверь ссылку заново.")
		case 206:
			expected := fmt.Sprintf("bytes %d-%d/%d", start, end, size)
			if actual := header(response, "content-range"); actual != "" && actual != expected {
				panic("Сервер вернул неверный диапазон видео.")
			}
			bytes := makeJS("Uint8Array", wait(response, "arrayBuffer"))
			if int64(bytes.Length()) != end-start+1 {
				panic("Загрузка фрагмента прервалась. Попробуй ещё раз.")
			}
			return bytes
		default:
			if status >= 500 && try < 2 {
				continue
			}
			raise(httpError("YouTube", status))
		}
	}
}

func (s *videoSession) verify(track value) {
	size := mediaSize(track)
	seen := map[int64]bool{}
	for _, start := range []int64{0, size / 2, max(0, size-1024)} {
		if !seen[start] {
			s.readRange(track, start, min(start+1023, size-1))
			seen[start] = true
		}
	}
}

func (s *videoSession) load(track value, base, span float64) value {
	size := mediaSize(track)
	data := makeJS("Uint8Array", size)
	blocks(size, func(start, end int64) {
		data.Call("set", s.readRange(track, start, end), start)
		s.status("Скачиваю видео и звук…", math.Round(base+span*float64(end+1)/float64(size)))
	})
	return data
}

func (s *videoSession) download(key string) {
	var selected value
	for _, choice := range s.choices {
		if str(choice, "key") == key {
			selected = choice
			break
		}
	}
	if !selected.Truthy() {
		panic("Сначала проверь ссылку и выбери качество.")
	}
	total := combinedSize(selected)
	video, audio := selected.Get("video"), selected.Get("audio")
	s.status("Проверяю начало, середину и конец видео и звука…", 0)
	s.verify(video)
	if audio.Truthy() {
		s.verify(audio)
	}
	if total > memoryThreshold {
		var written int64
		// Следующий фрагмент запрашивается после подтверждения записи.
		write := callback(async(func(args []value) any {
			chunk := args[0]
			wait(s.adapter, "request", object{"type": "write", "chunk": chunk})
			written += int64(num(chunk, "byteLength"))
			s.status("Сохраняю видео на диск…", min(int64(99), written*100/total))
			return nil
		}))
		defer write.Release()
		wait(s.adapter, "stream", selected, write)
		s.send("saved", object{})
		return
	}
	span := 95.0
	if audio.Truthy() {
		span = 70
	}
	data := s.load(video, 0, span)
	ext := str(selected, "ext")
	if audio.Truthy() {
		sound := s.load(audio, 70, 20)
		s.status("Объединяю видео со звуком в браузере…", 92)
		data = wait(s.adapter, "combine", data, sound)
		ext = "mp4"
	}
	blob := makeJS("Blob", []any{data}, object{"type": "video/" + ext})
	s.send("file", object{"blob": blob, "title": s.title, "height": selected.Get("height"), "ext": ext})
}
