//go:build js && wasm

package main

import (
	"regexp"
	"slices"
	"strings"
	"syscall/js"
)

var videoID = regexp.MustCompile("^[A-Za-z0-9_-]{11}$")
var rutubePath = regexp.MustCompile("(?i)^/(?:video|shorts|embed|play/embed)/([0-9a-f]{32})/?$")

// URL разбирает тот же браузер, который затем выполнит запрос.
func parseURL(raw string, base value) (url value) {
	defer func() {
		if recover() != nil {
			url = js.Undefined()
		}
	}()
	return js.Global().Get("URL").New(raw, base)
}

func plainAddress(url value) bool {
	return url.Truthy() && !url.Get("port").Truthy() && !url.Get("username").Truthy() && !url.Get("password").Truthy()
}

func userLink(raw, invalid string) value {
	raw = strings.TrimSpace(raw)
	lower := strings.ToLower(raw)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
		raw = "https://" + raw
	}
	url := parseURL(raw, js.Undefined())
	if !plainAddress(url) {
		panic(invalid)
	}
	return url
}

var servers = map[string][]string{
	"audio":   {"soundcloud.com", "sndcdn.com", "sndcdn.net", "soundcloud.cloud", "soundcloud.app.goo.gl"},
	"youtube": {"youtube.com", "youtubei.googleapis.com", "googlevideo.com"},
	"video":   {"googlevideo.com"},
	"rutube":  {"rutube.ru", "rtbcdn.ru", "rutubelist.ru"},
}

func mediaURL(service, raw string, base value) string {
	url := parseURL(raw, base)
	if plainAddress(url) && url.Get("protocol").String() == "https:" {
		host := url.Get("hostname").String()
		for _, root := range servers[service] {
			// Точка нужна, чтобы не принять чужой домен с похожим окончанием.
			if host == root || strings.HasSuffix(host, "."+root) {
				return url.Get("href").String()
			}
		}
	}
	return ""
}

func trustedLink(args []value) any {
	service := text(args[0])
	if url := mediaURL(service, text(args[1]), args[2]); url != "" {
		return url
	}
	switch service {
	case "audio":
		panic("Ссылка ведёт за пределы серверов SoundCloud.")
	case "rutube":
		panic("Rutube указал неподдерживаемый адрес видеопотока.")
	default:
		panic("Неожиданный адрес сервера YouTube.")
	}
}

func normalizeLink(args []value) any {
	url := userLink(text(args[0]), "Вставь полную ссылку на трек или плейлист SoundCloud.")
	switch url.Get("hostname").String() {
	case "www.soundcloud.com", "m.soundcloud.com", "soundcloud.com":
		url.Set("hostname", "soundcloud.com")
		parts := strings.FieldsFunc(url.Get("pathname").String(), func(r rune) bool { return r == '/' })
		sections := []string{"discover", "you", "search", "stations"}
		if len(parts) < 2 || (parts[1] == "sets" && len(parts) < 3) || slices.Contains(sections, parts[0]) {
			panic("Нужна ссылка на трек или плейлист, а не профиль.")
		}
	case "on.soundcloud.com", "soundcloud.app.goo.gl":
	default:
		panic("Нужна ссылка именно с SoundCloud.")
	}
	url.Set("protocol", "https:")
	url.Set("hash", "")
	params := url.Get("searchParams")
	keys := js.Global().Get("Array").Call("from", params.Call("keys"))
	for _, key := range list(keys) {
		if key.String() != "secret_token" {
			params.Call("delete", key)
		}
	}
	return url.Get("href")
}

func youtubeID(args []value) any {
	url := userLink(text(args[0]), "Вставь ссылку на видео YouTube.")
	path := url.Get("pathname").String()
	parts := strings.Split(path, "/")
	id := ""
	switch url.Get("hostname").String() {
	case "youtu.be":
		id = parts[1]
	case "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com":
		if path == "/watch" {
			id = text(url.Get("searchParams").Call("get", "v"))
		} else if len(parts) > 2 && slices.Contains([]string{"shorts", "embed", "live"}, parts[1]) {
			id = parts[2]
		}
	}
	if !videoID.MatchString(id) {
		panic("Нужна ссылка на отдельное видео YouTube.")
	}
	return id
}

func rutubeLink(args []value) any {
	url := userLink(text(args[0]), "Вставь ссылку на отдельное видео Rutube.")
	match := rutubePath.FindStringSubmatch(url.Get("pathname").String())
	if match == nil || !slices.Contains([]string{"rutube.ru", "www.rutube.ru", "m.rutube.ru"}, url.Get("hostname").String()) {
		panic("Нужна ссылка на открытое видео Rutube.")
	}
	return "https://rutube.ru/video/" + strings.ToLower(match[1]) + "/"
}
