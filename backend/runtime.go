//go:build js && wasm

package main

import (
	"fmt"
	"syscall/js"
	"time"
)

var global = js.Global()
var undef = js.Undefined()
var null = js.Null()
var val = js.ValueOf

func get(v value, keys ...string) value {
	for _, key := range keys {
		v = field(v, key)
	}
	return v
}

func str(v value, key string) string                 { return text(field(v, key)) }
func num(v value, key string) float64                { return number(field(v, key)) }
func yes(v value, key string) bool                   { return field(v, key).Truthy() }
func makeJS(name string, args ...any) value          { return global.Get(name).New(args...) }
func invoke(fn value, args ...any) value             { return await(fn.Invoke(args...)) }
func wait(v value, method string, args ...any) value { return await(v.Call(method, args...)) }
func merge(v value, patch object) value {
	return global.Get("Object").Call("assign", object{}, v, patch)
}

func raise(err value) { panic(js.Error{Value: err}) }
func aborted(signal value) {
	if signal.Truthy() {
		signal.Call("throwIfAborted")
	}
}

func ignore(work func()) { attempt(work) }
func timeout(ms int, signals ...value) value {
	deadline := global.Get("AbortSignal").Call("timeout", ms)
	all := []any{deadline}
	for _, s := range signals {
		if s.Truthy() {
			all = append(all, s)
		}
	}
	if len(all) == 1 {
		return deadline
	}
	return global.Get("AbortSignal").Call("any", all)
}

// Каждый вызов возвращает Promise сразу. Вкладка продолжает принимать
// сообщения об отмене, пока горутина ждёт сеть или запись на диск.
func async(fn handler) handler {
	return func(args []value) any {
		start := js.FuncOf(func(_ value, callbacks []value) any {
			resolve, reject := callbacks[0], callbacks[1]
			go func() {
				defer func() {
					if cause := recover(); cause != nil {
						if err, ok := cause.(js.Error); ok {
							reject.Invoke(err.Value)
						} else {
							reject.Invoke(makeJS("Error", fmt.Sprint(cause)))
						}
					}
				}()
				resolve.Invoke(fn(args))
			}()
			return nil
		})
		defer start.Release()
		return makeJS("Promise", start)
	}
}

func callback(fn handler) js.Func {
	return js.FuncOf(func(_ value, args []value) any { return fn(args) })
}

func delay(signal value, d time.Duration) {
	if !signal.Truthy() {
		time.Sleep(d)
		return
	}
	aborted(signal)
	stopped := make(chan struct{}, 1)
	stop := callback(func([]value) any { stopped <- struct{}{}; return nil })
	defer stop.Release()
	signal.Call("addEventListener", "abort", stop, object{"once": true})
	defer signal.Call("removeEventListener", "abort", stop)
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
	case <-stopped:
	}
	aborted(signal)
}

// Вызовы могут завершаться в любом порядке. Индекс сохраняет позицию
// фрагмента, а число горутин ограничивает количество параллельных запросов.
func parallel(count, limit int, work func(int), cancel func(value)) {
	if count == 0 {
		return
	}
	workers := min(count, limit)
	queue := make(chan int, count)
	for i := range count {
		queue <- i
	}
	close(queue)
	results := make(chan value, workers)
	for range workers {
		go func() {
			err := attempt(func() {
				for i := range queue {
					work(i)
				}
			})
			results <- err
		}()
	}
	var firstError value
	for range workers {
		if err := <-results; err.Truthy() && !firstError.Truthy() {
			firstError = err
			cancel(err)
		}
	}
	if firstError.Truthy() {
		raise(firstError)
	}
}

func bytesToJS(data []byte) value {
	out := makeJS("Uint8Array", len(data))
	js.CopyBytesToJS(out, data)
	return out
}
