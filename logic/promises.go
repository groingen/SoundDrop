//go:build js && wasm

package main

import (
	"fmt"
	"syscall/js"
)

// Ожидаем Promise только в отдельной горутине. Если заблокировать сам
// обработчик JavaScript, браузер не сможет вызвать ни один из этих колбэков.
func await(promise value) value {
	type answer struct {
		data   value
		failed bool
	}
	done := make(chan answer, 1)
	callback := func(failed bool) js.Func {
		return js.FuncOf(func(_ value, args []value) any {
			done <- answer{args[0], failed}
			return nil
		})
	}
	success, failure := callback(false), callback(true)
	defer success.Release()
	defer failure.Release()
	js.Global().Get("Promise").Call("resolve", promise).Call("then", success, failure)
	result := <-done
	if result.failed {
		panic(js.Error{Value: result.data})
	}
	return result.data
}

// Перехватываем исключение браузера на границе операции. Сохраняем
// исходный объект, чтобы отличить отмену пользователем от ошибки сети.
func attempt(work func()) (problem value) {
	defer func() {
		if cause := recover(); cause != nil {
			switch err := cause.(type) {
			case js.Error:
				problem = err.Value
			case string:
				problem = js.Global().Get("Error").New(err)
			default:
				problem = js.Global().Get("Error").New(fmt.Sprint(cause))
			}
		}
	}()
	work()
	return js.Undefined()
}
