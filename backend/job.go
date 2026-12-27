//go:build js && wasm

package main

import (
	"fmt"
	"math"
	"strings"
	"syscall/js"
)

type job struct {
	request, signal, services, progress value
	album, folder                       value
	total                               int
}

func percent(index, total int, part float64) float64 {
	return math.Floor((float64(index) + part/100) / float64(total) * 100)
}

func overallPercent(args []value) any {
	return percent(args[0].Int(), args[1].Int(), args[2].Float())
}

func (j *job) state() value { return j.progress.Call("current") }

func (j *job) publish(update object) { await(j.progress.Call("publish", update)) }

func (j *job) check() { j.signal.Call("throwIfAborted") }

func (j *job) cancelled(err value) bool {
	return j.signal.Get("aborted").Truthy() || text(field(err, "name")) == "AbortError"
}

func (j *job) message(err value) string { return explain(err) }

func (j *job) summary() string {
	state := j.state()
	message := "Готово. Музыка уже в твоих загрузках."
	if j.album.Truthy() {
		message = fmt.Sprintf("Сохранено %d из %d.", state.Get("saved").Int(), j.total)
	} else if j.folder.Truthy() {
		message = "Сохранено в папку «" + text(state.Get("folder")) + "»."
	}
	if count := state.Get("untagged"); count.Truthy() {
		message += fmt.Sprintf(" Не удалось записать теги для %d M4A. Имена файлов сохранены.", count.Int())
	}
	if failed := state.Get("failed").Length(); failed > 0 {
		message += fmt.Sprintf(" Пропущено: %d. Причины ниже.", failed)
	}
	return message
}

func (j *job) process() {
	j.check()
	j.publish(object{})
	collection := await(j.services.Call("openCollection", j.request.Get("url"), j.signal))
	j.album = collection.Get("playlist")
	tracks := collection.Get("tracks")
	j.total = tracks.Length()
	if j.album.Truthy() || !j.request.Get("saveAs").Truthy() {
		j.folder = await(j.services.Call("writableFolder"))
	}
	folder := first(text(field(j.folder, "name")), "SoundDrop")
	title := field(j.album, "title")
	if j.album.Truthy() {
		folder += "/" + safeName(nfc(text(title)), "Playlist")
	}
	j.publish(object{
		"isPlaylist":    j.album.Truthy(),
		"playlistTitle": title,
		"folder":        folder,
		"localFolder":   j.folder.Truthy(),
		"total":         j.total,
	})

	// Номер берём из исходного списка. Если трек 02 недоступен,
	// следующий всё равно получит номер 03.
	for index := 0; index < j.total; index++ {
		j.check()
		entry := tracks.Index(index)
		current := index + 1
		message := "Получаю трек…"
		if j.album.Truthy() {
			message = fmt.Sprintf("Получаю трек %d из %d…", current, j.total)
		}
		j.publish(object{
			"phase":        "resolving",
			"current":      current,
			"percent":      percent(index, j.total, 0),
			"title":        first(text(field(entry, "title")), fmt.Sprintf("Трек %d", current)),
			"artist":       artistOf(entry),
			"downloadId":   nil,
			"actualFormat": nil,
			"message":      message,
		})
		var id value
		err := attempt(func() { id = j.processTrack(entry, index) })
		state := j.state()
		update := object{"percent": percent(current, j.total, 0)}
		if err.Truthy() {
			if j.cancelled(err) || !j.album.Truthy() {
				panic(js.Error{Value: err})
			}
			failure := object{"index": current, "title": state.Get("title"), "message": j.message(err)}
			update["failed"] = state.Get("failed").Call("concat", failure)
		} else {
			update["saved"] = state.Get("saved").Int() + 1
			update["lastDownloadId"] = id
		}
		j.publish(update)
	}
	j.check()
	phase := "done"
	if j.state().Get("saved").Int() == 0 {
		phase = "error"
	}
	j.publish(object{"phase": phase, "percent": 100, "message": j.summary(), "downloadId": nil})
}

func (j *job) finishError(err value) {
	attempt(func() { await(j.progress.Call("flush")) })
	phase := "error"
	if j.cancelled(err) {
		phase = "cancelled"
	}
	if j.signal.Get("aborted").Truthy() {
		err = j.signal.Get("reason")
	}
	message := j.message(err)
	state := j.state()
	if state.Get("isPlaylist").Truthy() {
		message += fmt.Sprintf(" Сохранено %d из %d.", state.Get("saved").Int(), j.total)
	}
	final := js.Global().Get("Object").Call("assign", object{}, state, object{"phase": phase, "downloadId": nil, "message": message})
	await(j.services.Call("notify", final))
}

func first(names ...string) string {
	for _, s := range names {
		if s != "" {
			return s
		}
	}
	return ""
}

func artistOf(track value) string { return text(field(field(track, "user"), "username")) }

func nfc(s string) string { return js.Global().Get("String").New(s).Call("normalize", "NFC").String() }

func (j *job) processTrack(entry value, index int) value {
	source := await(j.services.Call("readTrack", entry, field(j.album, "secret_token"), j.signal))
	track := source.Get("track")
	convert := text(j.request.Get("format")) == "mp3"
	if convert && number(track.Get("duration")) > 30*60*1000 {
		panic("Для треков длиннее 30 минут выбери M4A.")
	}
	fallback := "Трек SoundCloud"
	if j.album.Truthy() {
		fallback = fmt.Sprintf("Трек %d", index+1)
	}
	title := first(strings.TrimSpace(text(track.Get("title"))), strings.TrimSpace(text(field(entry, "title"))), fallback)
	artist := first(artistOf(track), artistOf(entry), "SoundCloud")
	cover := first(text(field(j.album, "artwork_url")), text(track.Get("artwork_url")), text(field(entry, "artwork_url")))
	var artwork any
	if cover != "" {
		artwork = cover
	}
	j.publish(object{
		"title":    title,
		"artist":   artist,
		"artwork":  artwork,
		"duration": track.Get("duration"),
		"phase":    "downloading",
		"message":  "Скачиваю аудио…",
	})
	blob, ext := j.prepareAudio(source, convert)
	j.check()
	album := ""
	if j.album.Truthy() {
		album = first(text(j.album.Get("title")), "Playlist")
		tags := object{
			"title":  title,
			"artist": artist,
			"album":  j.album.Get("title"),
			"track":  fmt.Sprintf("%d/%d", index+1, j.total),
		}
		blob = j.addTags(blob, ext, tags)
	}
	filename := trackPath(nfc(artist), nfc(title), ext, nfc(album), index, j.total)
	message := "Сохраняю файл в загрузки Chrome…"
	if j.folder.Truthy() {
		message = "Сохраняю в «" + text(j.state().Get("folder")) + "»…"
	}
	j.publish(object{
		"phase":        "saving",
		"filename":     filename,
		"actualFormat": strings.ToUpper(ext),
		"message":      message,
	})
	j.check()
	if j.folder.Truthy() {
		await(j.services.Call("writeTrack", j.folder, filename, blob, j.signal))
		return js.Null()
	}
	saveAs := !j.album.Truthy() && j.request.Get("saveAs").Truthy()
	return await(j.services.Call("save", blob, filename, saveAs, j.signal, j.progress.Get("publish")))
}

func (j *job) prepareAudio(source value, convert bool) (value, string) {
	span := 85
	if convert {
		span = 60
	}
	report := j.progress.Call("report", "downloading", 5, span, "Скачиваю аудио…")
	audio := await(source.Call("readAudio", report))
	await(j.progress.Call("flush"))
	j.check()
	blob, ext := audio.Get("blob"), text(audio.Get("ext"))
	if !convert || ext == "mp3" {
		return blob, ext
	}
	message := "Преобразую в MP3 на твоём устройстве…"
	j.publish(object{"phase": "encoding", "message": message})
	report = j.progress.Call("report", "encoding", 68, 29, message)
	converted := await(j.services.Call("convertToMP3", blob, j.signal, report))
	await(j.progress.Call("flush"))
	return converted, "mp3"
}

func (j *job) addTags(blob value, ext string, tags object) value {
	if ext == "mp3" {
		return await(j.services.Call("tagMP3", blob, tags))
	}
	j.publish(object{"message": "Записываю название трека в M4A…"})
	var tagged value
	err := attempt(func() { tagged = await(j.services.Call("tagM4A", blob, tags, j.signal)) })
	if !err.Truthy() {
		return tagged
	}
	// Сбой записи тегов не портит исходный M4A. Отмену проверяем отдельно.
	j.check()
	j.publish(object{"untagged": number(j.state().Get("untagged")) + 1})
	return blob
}
