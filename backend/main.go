//go:build js && wasm

package main

import (
	"fmt"
	"syscall/js"
)

type value = js.Value
type object = map[string]any
type handler func([]value) any

// Ошибка одной ссылки не должна остановить весь экземпляр WebAssembly.
// Исключение в браузере выбросит bridge.js после возврата из Go.
func expose(fn handler) js.Func {
	return js.FuncOf(func(_ value, args []value) (result any) {
		defer func() {
			if problem := recover(); problem != nil {
				result = js.Global().Get("Error").New(fmt.Sprint(problem))
			}
		}()
		return fn(args)
	})
}

func field(v value, key string) value {
	if !v.Truthy() {
		return js.Undefined()
	}
	return v.Get(key)
}

func text(v value) string {
	if v.IsUndefined() || v.IsNull() {
		return ""
	}
	return v.String()
}

func number(v value) float64 {
	if v.Type() == js.TypeNumber {
		return v.Float()
	}
	if !v.Truthy() {
		return 0
	}
	return js.Global().Get("Number").Invoke(v).Float()
}

func list(v value) []value {
	if !v.Truthy() {
		return nil
	}
	items := make([]value, v.Length())
	for i := range items {
		items[i] = v.Index(i)
	}
	return items
}

func main() {
	api := object{}
	for name, fn := range map[string]handler{
		"name": cleanName, "path": downloadPath, "validPath": validPath,
		"link": normalizeLink, "trusted": trustedLink, "youtubeId": youtubeID, "rutube": rutubeLink,
		"playlist": audioPlaylist, "checkVideo": checkVideo, "variants": videoVariants,
		"qualities": qualities, "menu": qualityMenu, "selectTrack": selectTrack,
		"runJob": async(runJob), "percent": overallPercent,
	} {
		api[name] = expose(fn)
	}
	for name, fn := range operations {
		api[name] = expose(async(fn))
	}
	for name, fn := range immediate {
		api[name] = expose(fn)
	}
	js.Global().Set("soundDrop", api)
	select {}
}

var operations = map[string]handler{}
var immediate = map[string]handler{}
