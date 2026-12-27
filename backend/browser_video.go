//go:build js && wasm

package main

import "fmt"

func init() {
	operations["saveVideo"] = saveVideo
	operations["relay"] = relay
	operations["videoFile"] = videoFile
}

// Во время диалога сохранения пользователь может отменить задание.
// Проверяем актуальность ещё раз после получения номера загрузки.
func saveVideo(a []value) any {
	message, url, current := a[0], text(a[1]), a[2]
	ext := str(message, "ext")
	if !extensionBlob(url) || (ext != "mp4" && ext != "webm") {
		panic("Неверный формат видео.")
	}
	title := safeName(nfc(str(message, "title")), "YouTube")
	filename := fmt.Sprintf("SoundDrop/YouTube/%s — %dp.%s", title, message.Get("height").Int(), ext)
	downloads := chrome("downloads")
	id := wait(downloads, "download", object{
		"url": url, "filename": filename, "saveAs": false, "conflictAction": "uniquify",
	})
	if !current.Invoke().Bool() {
		ignore(func() { wait(downloads, "cancel", id) })
		return null
	}
	return id
}

func relay(a []value) any {
	message := a[0]
	request := object{"videoId": message.Get("videoId")}
	if yes(message, "mediaURL") {
		request["type"] = "YOUTUBE_MEDIA_PROXY"
		request["url"] = message.Get("mediaURL")
		request["range"] = message.Get("range")
	} else {
		request["type"] = "YOUTUBE_PLAYER_PROXY"
		request["body"] = message.Get("body")
		request["headers"] = message.Get("headers")
	}
	response := send(request)
	if !yes(response, "ok") {
		panic(first(str(response, "error"), "YouTube не ответил."))
	}
	return object{"type": "proxy-result", "id": message.Get("id"), "status": response.Get("status"),
		"body": response.Get("body"), "data": response.Get("data")}
}

// Диалог выбора файла должен открываться по клику на странице.
// Запись и откат при ошибке выполняются в одной операции.
func videoFile(a []value) any {
	handle, signal := a[0], a[3]
	aborted(signal)
	file := wait(handle, "createWritable")
	committed := false
	defer func() {
		if !committed {
			ignore(func() { wait(file, "abort") })
		}
	}()
	size := saveRutube([]value{a[1], a[2], file, signal, a[4], a[5]})
	aborted(signal)
	wait(file, "close")
	committed = true
	return size
}
