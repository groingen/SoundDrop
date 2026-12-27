//go:build js && wasm

package main

import (
	"encoding/base64"
	"fmt"
	"time"
)

func init() { operations["player"] = downloadPlayer }

func playerBlock(tab, script value, id string) value {
	pages := wait(chrome("scripting"), "executeScript", object{
		"target": object{"tabId": tab}, "world": "MAIN", "func": script,
		"args": []any{id, "hd1080", maxVideoBytes},
	})
	if pages.Length() == 0 {
		panic("Вкладка YouTube изменилась.")
	}
	return pages.Index(0).Get("result")
}

func collectPlayer(id string, signal, progress, adapter value) value {
	tabs := chrome("tabs")
	home := wait(tabs, "getCurrent")
	tab := wait(tabs, "create", object{"url": "https://www.youtube.com/watch?v=" + id + "&t=1s", "active": false}).Get("id")
	defer closeTab(tab)
	closeWindow := callback(func([]value) any { go closeTab(tab); return nil })
	defer closeWindow.Release()
	global.Call("addEventListener", "pagehide", closeWindow)
	defer global.Call("removeEventListener", "pagehide", closeWindow)
	signal.Call("addEventListener", "abort", closeWindow, object{"once": true})
	defer signal.Call("removeEventListener", "abort", closeWindow)
	wait(tabs, "update", tab, object{"muted": true})
	parts := map[string][]any{"video": {}, "audio": {}}
	var duration, end float64
	var total int64
	started := false
	last := time.Now()
	for {
		delay(signal, 350*time.Millisecond)
		if time.Since(last) > 120*time.Second {
			panic("Плеер не загрузил следующий фрагмент.")
		}
		if !started {
			if str(wait(tabs, "get", tab), "status") != "complete" {
				continue
			}
			started = playerBlock(tab, adapter.Get("startPlayer"), id).Truthy()
			if started {
				wait(tabs, "update", tab, object{"active": true})
			}
			continue
		}
		block := playerBlock(tab, adapter.Get("nextBlock"), id)
		if !block.Truthy() || yes(block, "error") {
			panic(first(str(block, "error"), "Плеер остановлен."))
		}
		for _, kind := range []string{"video", "audio"} {
			if !yes(block, kind) {
				continue
			}
			bytes, err := base64.StdEncoding.DecodeString(str(block, kind))
			if err != nil {
				panic("Повреждён фрагмент видео.")
			}
			total += int64(len(bytes))
			if total > maxVideoBytes {
				panic("Лимит YouTube — 3 ГБ.")
			}
			parts[kind] = append(parts[kind], makeJS("Blob", []any{bytesToJS(bytes)}))
		}
		if num(block, "end") > end {
			if end == 0 && yes(wait(tabs, "get", tab), "active") {
				wait(tabs, "update", home.Get("id"), object{"active": true})
			}
			end, duration = num(block, "end"), num(block, "duration")
			last = time.Now()
			progress.Invoke(fmt.Sprintf("Загружаю 1080p со звуком · %.0f МБ", float64(total)/1e6), end/duration*85)
		}
		if yes(block, "done") {
			break
		}
	}
	result := object{"height": 1080, "duration": duration}
	for kind, chunks := range parts {
		blob := makeJS("Blob", chunks)
		result[kind] = object{"blob": blob, "content_length": blob.Get("size")}
	}
	return val(result)
}

func downloadPlayer(a []value) any {
	id, signal, progress, adapter := text(a[0]), a[2], a[3], a[4]
	aborted(signal)
	if !videoID.MatchString(id) || number(a[1]) != 1080 {
		panic("Неверные параметры ролика.")
	}
	choice := collectPlayer(id, signal, progress, adapter)
	progress.Invoke("Собираю MP4…", 86)
	var output []any
	var written int64
	write := callback(async(func(args []value) any {
		aborted(signal)
		written += int64(num(args[0], "byteLength"))
		if written > maxVideoBytes {
			panic("Лимит YouTube — 3 ГБ.")
		}
		output = append(output, makeJS("Blob", []any{args[0]}))
		return nil
	}))
	defer write.Release()
	wait(adapter, "stream", choice, write)
	return makeJS("Blob", output, object{"type": "video/mp4"})
}
