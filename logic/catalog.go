//go:build js && wasm

package main

import "regexp"

var clientPattern = regexp.MustCompile(`client_id\s*[:=]\s*["']([a-zA-Z0-9]{32})["']`)
var scriptPattern = regexp.MustCompile(`(?i)<script\b[^>]*\bsrc=["']([^"']+)["']`)
var trackID = regexp.MustCompile(`^[0-9]+$`)
var clientID string

func init() {
	operations["discoverClient"] = func(a []value) any { return discoverClient(a[0]) }
	operations["collection"] = func(a []value) any { return collection(text(a[0]), text(a[1]), a[2]) }
	operations["track"] = func(a []value) any { return loadTrack(a[0], text(a[1]), a[2], a[3]) }
	operations["resolveTrack"] = func(a []value) any {
		result := collection(text(a[0]), text(a[1]), a[2])
		if yes(result, "playlist") {
			panic("Эта ссылка не ведёт на отдельный трек.")
		}
		return selectTrack([]value{result.Get("tracks").Index(0)})
	}
	operations["openCollection"] = func(a []value) any {
		return withClient(a[1], func(client string) value { return collection(text(a[0]), client, a[1]) })
	}
	operations["readTrack"] = func(a []value) any {
		return withClient(a[2], func(client string) value { return loadTrack(a[0], client, a[2], a[1]) })
	}
}

func discoverClient(signal value) string {
	const home = "https://soundcloud.com/"
	page := soundRequest(home, signal, undef, 2).body().String()
	if match := clientPattern.FindStringSubmatch(page); match != nil {
		return match[1]
	}
	scripts := scriptPattern.FindAllStringSubmatch(page, -1)
	tried := 0
	for i := len(scripts) - 1; i >= 0 && tried < 16; i-- {
		url := mediaURL("audio", scripts[i][1], val(home))
		if url == "" {
			continue
		}
		tried++
		var match []string
		ignore(func() { match = clientPattern.FindStringSubmatch(soundRequest(url, signal, undef, 0).body().String()) })
		aborted(signal)
		if match != nil {
			return match[1]
		}
	}
	panic("SoundCloud изменил сайт. Не удалось получить ключ подключения.")
}

func withClient(signal value, work func(string) value) value {
	if clientID == "" {
		clientID = discoverClient(signal)
	}
	var result value
	err := attempt(func() { result = work(clientID) })
	if !err.Truthy() {
		return result
	}
	if status := num(err, "status"); status != 401 && status != 403 {
		raise(err)
	}
	// После обновления сайта старый идентификатор клиента может устареть.
	clientID = ""
	clientID = discoverClient(signal)
	return work(clientID)
}

func collection(link, client string, signal value) value {
	if str(makeJS("URL", link), "hostname") != "soundcloud.com" {
		link = soundRequest(link, signal, undef, 2).url
		link = normalizeLink([]value{val(link)}).(value).String()
	}
	url := withParams("https://api-v2.soundcloud.com/resolve", map[string]string{"url": link, "client_id": client})
	entity := soundRequest(url, signal, undef, 2).json()
	switch str(entity, "kind") {
	case "track":
		return val(object{"playlist": nil, "tracks": []any{entity}})
	case "playlist":
		tracks := entity.Get("tracks")
		if !global.Get("Array").Call("isArray", tracks).Bool() || tracks.Length() == 0 {
			panic("Плейлист пуст или в нём нет доступных треков.")
		}
		if num(entity, "track_count") > float64(tracks.Length()) {
			panic("SoundCloud вернул неполный список треков. Попробуй ещё раз.")
		}
		return val(object{"playlist": entity, "tracks": tracks})
	default:
		panic("Эта ссылка не ведёт на трек или плейлист.")
	}
}

func loadTrack(entry value, client string, signal, secret value) value {
	track := entry
	if str(entry, "kind") != "track" || !yes(entry, "media") {
		id := global.Get("String").Invoke(field(entry, "id")).String()
		if !trackID.MatchString(id) {
			panic("Трек удалён или недоступен.")
		}
		url := withParams("https://api-v2.soundcloud.com/tracks/"+id, map[string]string{
			"client_id": client, "secret_token": first(str(entry, "secret_token"), text(secret)),
		})
		track = soundRequest(url, signal, undef, 2).json()
	}
	return val(selectTrack([]value{track}))
}
