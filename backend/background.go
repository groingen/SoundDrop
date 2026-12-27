//go:build js && wasm

package main

import (
	"fmt"
	"strings"
	"sync"
	"time"
)

func init() {
	operations["background"] = background
	operations["finished"] = func(a []value) any {
		delta := a[0]
		state := text(get(delta, "state", "current"))
		if state == "complete" || state == "interrupted" {
			finishDownload(delta.Get("id"), state, get(delta, "error", "current"))
		}
		return nil
	}
	operations["suggest"] = suggest
	operations["save"] = save
	immediate["confirm"] = func(a []value) any {
		if ch := waiting[str(a[0], "url")]; ch != nil {
			select {
			case ch <- a[0]:
			default:
			}
		}
		return nil
	}
}

func chrome(key string) value      { return global.Get("chrome").Get(key) }
func storage(area string) value    { return chrome("storage").Get(area) }
func saved(area, key string) value { return wait(storage(area), "get", key).Get(key) }
func send(message object) value    { return wait(chrome("runtime"), "sendMessage", message) }

var opening sync.Mutex

func offscreenExists() bool {
	return wait(chrome("runtime"), "getContexts", object{"contextTypes": []any{"OFFSCREEN_DOCUMENT"}}).Length() > 0
}

func ensureOffscreen() {
	opening.Lock()
	defer opening.Unlock()
	if offscreenExists() {
		return
	}
	wait(chrome("offscreen"), "createDocument", object{
		"url": "extension/workers/offscreen.html", "reasons": []any{"BLOBS", "WORKERS"},
		"justification": "Process audio and save playlists after the popup closes.",
	})
}

func updateState(state value) {
	updated := merge(state, object{"updated": global.Get("Date").Call("now")})
	wait(storage("local"), "set", object{"job": updated})
}

func syncState(restarted bool) {
	current := saved("local", "job")
	if !current.Truthy() {
		return
	}
	switch str(current, "phase") {
	case "done", "error", "cancelled":
		return
	}
	if !restarted && offscreenExists() {
		return
	}
	message := "Предыдущая загрузка прервалась. Нажми «Скачать», чтобы начать снова."
	if restarted {
		message = "Chrome был закрыт. Нажми «Скачать», чтобы начать заново."
	}
	updateState(merge(current, object{"phase": "error", "message": message}))
}

func background(a []value) any {
	message := a[0]
	switch str(message, "type") {
	case "SYNC":
		syncState(false)
	case "STARTUP":
		syncState(true)
	case "START":
		link := normalizeLink([]value{field(message, "url")})
		format := "mp3"
		if str(message, "format") == "m4a" {
			format = "m4a"
		}
		ensureOffscreen()
		result := send(object{"target": "offscreen", "type": "START", "url": link, "format": format, "saveAs": yes(message, "saveAs")})
		if !yes(result, "ok") {
			panic(first(str(result, "error"), "Не удалось запустить загрузку."))
		}
		return result
	case "CANCEL":
		ignore(func() { send(object{"target": "offscreen", "type": "CANCEL"}) })
	case "STATE":
		updateState(message.Get("state"))
	case "SAVE":
		return saveDownload(message)
	case "CANCEL_DOWNLOAD":
		ignore(func() { wait(chrome("downloads"), "cancel", message.Get("id")) })
	case "SHOW":
		state := saved("local", "job")
		for _, key := range []string{"lastDownloadId", "downloadId"} {
			if id := field(state, key); global.Get("Number").Call("isInteger", id).Bool() {
				wait(chrome("downloads"), "show", id)
				break
			}
		}
	case "YOUTUBE_MEDIA_CLOSE", "YOUTUBE_MEDIA_PROXY", "YOUTUBE_PLAYER_PROXY":
		return videoCommand(message, a[1])
	default:
		panic("Неизвестная команда.")
	}
	return object{"ok": true}
}

func extensionBlob(url string) bool {
	return strings.HasPrefix(url, "blob:chrome-extension://"+str(chrome("runtime"), "id")+"/")
}

func suggest(a []value) any {
	item := a[0]
	url := str(item, "url")
	if str(item, "byExtensionId") != str(chrome("runtime"), "id") || !extensionBlob(url) {
		return undef
	}
	name := saved("session", "filename:"+url)
	if !name.Truthy() {
		return undef
	}
	return object{"filename": name, "conflictAction": "uniquify"}
}

func saveDownload(message value) any {
	url := str(message, "url")
	if !extensionBlob(url) {
		panic("Неверный адрес файла.")
	}
	if !validPath([]value{message.Get("filename")}).(bool) {
		panic("Неверное имя файла.")
	}
	name := "SoundDrop/" + str(message, "filename")
	key := "filename:" + url
	store := storage("session")
	wait(store, "set", object{key: name})
	var id value
	err := attempt(func() {
		id = wait(chrome("downloads"), "download", object{
			"url": url, "filename": name, "saveAs": yes(message, "saveAs"), "conflictAction": "uniquify",
		})
	})
	if err.Truthy() {
		wait(store, "remove", key)
		raise(err)
	}
	wait(store, "set", object{fmt.Sprintf("blob:%d", id.Int()): url})
	// У маленького файла событие завершения иногда приходит раньше ID.
	items := wait(chrome("downloads"), "search", object{"id": id})
	if items.Length() > 0 {
		item := items.Index(0)
		if state := str(item, "state"); state != "in_progress" {
			finishDownload(id, state, item.Get("error"))
		}
	}
	return object{"ok": true, "id": id}
}

var finishLock sync.Mutex

func finishDownload(id value, state string, err value) {
	finishLock.Lock()
	defer finishLock.Unlock()
	key := fmt.Sprintf("blob:%d", id.Int())
	url := text(saved("session", key))
	if url == "" {
		return
	}
	ignore(func() {
		send(object{"target": "offscreen", "type": "SAVED", "url": url, "id": id, "state": state, "error": err})
	})
	wait(storage("session"), "remove", []any{key, "filename:" + url})
}

var waiting = map[string]chan value{}

func save(a []value) any {
	blob, filename, saveAs, signal, publish := a[0], a[1], a[2], a[3], a[4]
	aborted(signal)
	url := global.Get("URL").Call("createObjectURL", blob).String()
	defer global.Get("URL").Call("revokeObjectURL", url)
	done := make(chan value, 1)
	waiting[url] = done
	defer delete(waiting, url)
	cancelled := make(chan struct{}, 1)
	stop := callback(func([]value) any { cancelled <- struct{}{}; return nil })
	defer stop.Release()
	signal.Call("addEventListener", "abort", stop, object{"once": true})
	defer signal.Call("removeEventListener", "abort", stop)
	result := send(object{"type": "SAVE", "url": url, "filename": filename, "saveAs": saveAs})
	if !yes(result, "ok") {
		panic(first(str(result, "error"), "Не удалось сохранить файл."))
	}
	id := result.Get("id")
	cancel := func() { ignore(func() { send(object{"type": "CANCEL_DOWNLOAD", "id": id}) }); aborted(signal) }
	if yes(signal, "aborted") {
		cancel()
	}
	invoke(publish, object{"downloadId": id})
	select {
	case <-cancelled:
		cancel()
	case item := <-done:
		if str(item, "state") != "complete" {
			if str(item, "error") == "USER_CANCELED" {
				raise(makeJS("DOMException", "Сохранение отменено.", "AbortError"))
			}
			panic("Chrome не сохранил файл: " + first(str(item, "error"), "загрузка прервана") + ".")
		}
	}
	return id
}

var videoTabs = map[string]value{}

func closeTab(id value) {
	if id.Truthy() {
		ignore(func() { wait(chrome("tabs"), "remove", id) })
	}
}

func waitForTab(id value) {
	for range 50 {
		if str(wait(chrome("tabs"), "get", id), "status") == "complete" {
			return
		}
		time.Sleep(300 * time.Millisecond)
	}
	panic("Страница YouTube не загрузилась.")
}

func videoCommand(message, scripts value) any {
	id := str(message, "videoId")
	if !videoID.MatchString(id) {
		panic("Неверные параметры ролика.")
	}
	tab := videoTabs[id]
	kind := str(message, "type")
	if kind == "YOUTUBE_MEDIA_CLOSE" {
		delete(videoTabs, id)
		closeTab(tab)
		return object{"ok": true}
	}
	var args []any
	var script value
	if kind == "YOUTUBE_PLAYER_PROXY" {
		body := str(message, "body")
		if len(body) > 60000 || str(global.Get("JSON").Call("parse", body), "videoId") != id {
			panic("Неверный запрос к YouTube.")
		}
		script = scripts.Get("player")
		args = []any{body, message.Get("headers")}
		tab = undef
	} else {
		url := checked("video", str(message, "url"))
		interval := str(message, "range")
		var start, end int64
		n, err := fmt.Sscanf(interval, "bytes=%d-%d", &start, &end)
		if n != 2 || err != nil || start < 0 || end < start || end-start >= 1<<20 || interval != fmt.Sprintf("bytes=%d-%d", start, end) {
			panic("Неверный диапазон видео.")
		}
		script = scripts.Get("range")
		args = []any{url, interval}
		if tab.Truthy() && attempt(func() { wait(chrome("tabs"), "get", tab) }).Truthy() {
			tab = undef
		}
	}
	if !tab.Truthy() {
		tab = wait(chrome("tabs"), "create", object{"url": "https://www.youtube.com/watch?v=" + id, "active": false}).Get("id")
		if kind == "YOUTUBE_PLAYER_PROXY" {
			defer closeTab(tab)
		} else {
			videoTabs[id] = tab
		}
	}
	waitForTab(tab)
	result := wait(chrome("scripting"), "executeScript", object{"target": object{"tabId": tab}, "world": "MAIN", "func": script, "args": args})
	if result.Length() == 0 || !yes(result.Index(0), "result") {
		panic("YouTube не ответил из вкладки.")
	}
	return merge(result.Index(0).Get("result"), object{"ok": true})
}
