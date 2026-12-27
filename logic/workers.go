//go:build js && wasm

package main

import (
	"fmt"
	"syscall/js"
)

func init() {
	immediate["offscreen"] = offscreen
	operations["folderSetting"] = folderSetting
	operations["tagM4A"] = tagM4A
	immediate["encode"] = encode
	immediate["ffmpeg"] = runFFmpeg
}

var active value

// Одновременно пишем только один плейлист. Уведомления SAVED могут
// приходить, пока задание ещё ждёт ответ на команду SAVE.
func offscreen(a []value) any {
	message, services := a[0], a[1]
	switch str(message, "type") {
	case "START":
		if active.Truthy() {
			return object{"ok": false, "error": "Дождись текущей загрузки или отмени её."}
		}
		active = makeJS("AbortController")
		signal := active.Get("signal")
		go func() {
			defer func() { active = undef }()
			err := attempt(func() { runJob([]value{message, signal, services}) })
			if err.Truthy() {
				ignore(func() {
					wait(services, "notify", object{"phase": "error", "message": explain(err), "saved": 0, "failed": []any{}, "percent": 0})
				})
			}
		}()
	case "CANCEL":
		if active.Truthy() {
			active.Call("abort", makeJS("DOMException", "Загрузка отменена.", "AbortError"))
		}
	case "SAVED":
		immediate["confirm"]([]value{message})
	}
	return object{"ok": true}
}

// Кодирование выполняется в выделенном Worker. Между кадрами передаём
// только изменившийся процент, чтобы не перегружать очередь сообщений.
func encode(a []value) any {
	data, constructor, notify := a[0], a[1], a[2]
	left, right := data.Get("left"), data.Get("right")
	channels := 1
	if right.Truthy() {
		channels = 2
	}
	encoder := constructor.New(channels, data.Get("sampleRate"), 192)
	chunks := makeJS("Array")
	appendChunk := func(part value) {
		if part.Length() > 0 {
			chunks.Call("push", makeJS("Uint8Array", part))
		}
	}
	const frameSize = 1152
	last := -1
	for start := 0; start < left.Length(); start += frameSize {
		end := min(start+frameSize, left.Length())
		samples := pcm([]value{left.Call("subarray", start, end)})
		if channels == 2 {
			second := pcm([]value{right.Call("subarray", start, end)})
			appendChunk(encoder.Call("encodeBuffer", samples, second))
		} else {
			appendChunk(encoder.Call("encodeBuffer", samples))
		}
		done := int(int64(start) * 100 / int64(left.Length()))
		if done != last {
			notify.Invoke(done)
			last = done
		}
	}
	appendChunk(encoder.Call("flush"))
	return chunks
}

func runFFmpeg(a []value) any {
	ff, operation := a[0], text(a[1])
	fs := ff.Get("FS")
	var args []any
	var output string
	switch operation {
	case "tag":
		fs.Call("writeFile", "input.m4a", a[2])
		defer fs.Call("unlink", "input.m4a")
		output = "tagged.m4a"
		args = []any{"-i", "input.m4a", "-map", "0:a:0", "-c", "copy", "-map_metadata", "-1"}
		args = append(args, metadata([]value{a[3]}).([]any)...)
	case "mux":
		fs.Call("writeFile", "video", a[2])
		defer fs.Call("unlink", "video")
		fs.Call("writeFile", "audio", a[3])
		defer fs.Call("unlink", "audio")
		output = "out.mp4"
		args = []any{"-i", "video", "-i", "audio", "-map", "0:v:0", "-map", "1:a:0", "-c", "copy"}
	default:
		panic("Неизвестная операция FFmpeg.")
	}
	args = append(args, "-movflags", "+faststart", output)
	if status := ff.Call("exec", args...).Int(); status != 0 {
		panic(fmt.Sprintf("FFmpeg не смог записать %s (код %d).", output, status))
	}
	defer fs.Call("unlink", output)
	return fs.Call("readFile", output)
}

// Читаем настройки через IndexedDB. Объект папки нельзя сериализовать
// в JSON, поэтому сохраняем дескриптор Chrome как есть.
func folderSetting(a []value) any {
	if !global.Get("indexedDB").Truthy() {
		return null
	}
	request := global.Get("indexedDB").Call("open", "sounddrop-files", 1)
	upgrade := callback(func([]value) any { request.Get("result").Call("createObjectStore", "settings"); return nil })
	defer upgrade.Release()
	request.Set("onupgradeneeded", upgrade)
	awaitEvent(request, "onsuccess", "onerror")
	db := request.Get("result")
	defer db.Call("close")
	handle := a[0]
	mode := "readonly"
	if !handle.IsUndefined() {
		mode = "readwrite"
	}
	tx := db.Call("transaction", "settings", mode)
	store := tx.Call("objectStore", "settings")
	var result value
	switch {
	case handle.IsUndefined():
		result = store.Call("get", "folder")
	case handle.IsNull():
		result = store.Call("delete", "folder")
	default:
		result = store.Call("put", handle, "folder")
	}
	awaitEvent(tx, "oncomplete", "onabort")
	if !yes(result, "result") {
		return null
	}
	return result.Get("result")
}

func awaitEvent(target value, success, failure string) {
	done := make(chan bool, 1)
	listen := func(event string, ok bool) js.Func {
		fn := callback(func([]value) any { done <- ok; return nil })
		target.Set(event, fn)
		return fn
	}
	good, bad := listen(success, true), listen(failure, false)
	defer good.Release()
	defer bad.Release()
	defer target.Set(success, null)
	defer target.Set(failure, null)
	if !<-done {
		raise(target.Get("error"))
	}
}

// У каждой операции свой Worker. При отмене освобождаем его сразу,
// даже если кодек ещё не успел вернуть первый блок.
func audioWorker(worker, signal, payload, transfer, report value) value {
	defer worker.Call("terminate")
	aborted(signal)
	done := make(chan value, 1)
	finish := func(result value) {
		select {
		case done <- result:
		default:
		}
	}
	onMessage := callback(func(a []value) any {
		data := a[0].Get("data")
		if yes(data, "error") || yes(data, "done") || yes(data, "blob") {
			finish(data)
		} else if report.Truthy() {
			report.Invoke(data.Get("percent"))
		}
		return nil
	})
	onError := callback(func(a []value) any {
		finish(val(object{"error": first(str(a[0], "message"), "Не удалось запустить обработку аудио.")}))
		return nil
	})
	cancel := callback(func([]value) any { finish(undef); return nil })
	defer onMessage.Release()
	defer onError.Release()
	defer cancel.Release()
	worker.Set("onmessage", onMessage)
	worker.Set("onerror", onError)
	defer worker.Set("onmessage", null)
	defer worker.Set("onerror", null)
	signal.Call("addEventListener", "abort", cancel, object{"once": true})
	defer signal.Call("removeEventListener", "abort", cancel)
	worker.Call("postMessage", payload, transfer)
	result := <-done
	aborted(signal)
	if yes(result, "error") {
		panic(str(result, "error"))
	}
	if yes(result, "blob") {
		return result.Get("blob")
	}
	return makeJS("Blob", result.Get("chunks"), object{"type": "audio/mpeg"})
}

func tagM4A(a []value) any {
	aborted(a[2])
	worker := makeJS("Worker", "audio-metadata-worker.js", object{"type": "module"})
	return audioWorker(worker, a[2], val(object{"blob": a[0], "tags": a[1]}), val([]any{}), undef)
}

func encodeBuffer(samples, signal, progress value) value {
	left := samples.Call("getChannelData", 0).Call("slice")
	right := null
	transfer := []any{left.Get("buffer")}
	if num(samples, "numberOfChannels") > 1 {
		right = samples.Call("getChannelData", 1).Call("slice")
		transfer = append(transfer, right.Get("buffer"))
	}
	payload := val(object{"left": left, "right": right, "sampleRate": samples.Get("sampleRate")})
	return audioWorker(makeJS("Worker", "encoder.js"), signal, payload, val(transfer), progress)
}
