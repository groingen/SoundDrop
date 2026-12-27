//go:build js && wasm

package main

import (
	"fmt"
	"strings"
	"syscall/js"
	"time"
)

func init() {
	operations["request"] = request
	immediate["errorMessage"] = func(a []value) any { return explain(a[0]) }
}

func explain(err value) string {
	switch str(err, "name") {
	case "AbortError":
		return "Загрузка отменена."
	case "TimeoutError":
		return "SoundCloud долго не отвечает. Попробуй ещё раз."
	case "TypeError":
		return "Не удалось подключиться к SoundCloud. Проверь интернет и доступность сайта."
	}
	return first(str(err, "message"), "Не удалось скачать трек.")
}

func httpError(service string, status int) value {
	message := fmt.Sprintf("%s вернул ошибку %d.", service, status)
	if service == "SoundCloud" {
		switch status {
		case 401:
			message = "SoundCloud не разрешил доступ к этому треку."
		case 403:
			message = "Трек недоступен: ограничение доступа или региона."
		case 404:
			message = "Трек не найден. Проверь ссылку."
		case 429:
			message = "Слишком много запросов к SoundCloud. Попробуй через несколько минут."
		}
	}
	err := makeJS("Error", message)
	err.Set("status", status)
	return err
}

func checked(service, raw string) string {
	return trustedLink([]value{val(service), val(raw), undef}).(string)
}

func retryable(err value) bool {
	status := num(err, "status")
	return status == 0 || status == 429 || status >= 500
}

type reply struct {
	url            string
	status         int
	headers, bytes value
}

func (r reply) body() value { return makeJS("TextDecoder").Call("decode", r.bytes) }
func (r reply) json() value { return global.Get("JSON").Call("parse", r.body()) }

func soundRequest(url string, signal, headers value, retries int) reply {
	url = checked("audio", url)
	var result reply
	for n := 0; ; n++ {
		aborted(signal)
		err := attempt(func() {
			// Таймер действует до последнего байта, включая чтение тела ответа.
			response := wait(global, "fetch", url, object{
				"signal": timeout(30000, signal), "headers": headers, "credentials": "omit",
				"cache": "no-store", "referrerPolicy": "no-referrer",
			})
			final := checked("audio", first(str(response, "url"), url))
			status := response.Get("status").Int()
			if !yes(response, "ok") {
				raise(httpError("SoundCloud", status))
			}
			result = reply{final, status, response.Get("headers"), makeJS("Uint8Array", wait(response, "arrayBuffer"))}
		})
		if !err.Truthy() {
			return result
		}
		aborted(signal)
		if n >= retries || !retryable(err) {
			raise(err)
		}
		delay(signal, time.Duration(n+1)*700*time.Millisecond)
	}
}

func request(a []value) any {
	options := a[1]
	retries := 2
	if count := field(options, "retries"); count.Type() == js.TypeNumber {
		retries = count.Int()
	}
	r := soundRequest(text(a[0]), field(options, "signal"), field(options, "headers"), retries)
	return object{"url": r.url, "bytes": r.bytes, "status": r.status, "headers": r.headers}
}

func withParams(base string, params map[string]string) string {
	url := makeJS("URL", base)
	for key, v := range params {
		if v != "" {
			url.Get("searchParams").Call("set", key, v)
		}
	}
	return url.Get("href").String()
}

func header(response value, key string) string {
	return strings.TrimSpace(text(response.Get("headers").Call("get", key)))
}
