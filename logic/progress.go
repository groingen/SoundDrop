//go:build js && wasm

package main

import (
	"syscall/js"
	"time"
)

// Запросы к Chrome асинхронны. Каждое уведомление ждёт предыдущее,
// чтобы запоздавшие 90% не затёрли итоговый статус.
type progressLog struct {
	current, pending, notify value
	last                     time.Time
	callbacks                []js.Func
}

func (p *progressLog) enqueue(patch value) value {
	p.current = global.Get("Object").Call("assign", object{}, p.current, patch)
	send := p.notify.Call("bind", undef, p.current)
	p.pending = p.pending.Call("then", send)
	return p.pending
}

func (p *progressLog) keep(fn handler) value {
	cb := callback(fn)
	p.callbacks = append(p.callbacks, cb)
	return cb.Value
}

func (p *progressLog) report(a []value) any {
	phase, start, span, message := a[0], number(a[1]), number(a[2]), a[3]
	return p.keep(func(args []value) any {
		part := number(args[0])
		if part < 100 && time.Since(p.last) < 250*time.Millisecond {
			return nil
		}
		p.last = time.Now()
		done := percent(p.current.Get("current").Int()-1, p.current.Get("total").Int(), start+span*part/100)
		p.enqueue(val(object{"phase": phase, "percent": done, "message": message}))
		return nil
	})
}

func (p *progressLog) release() {
	for _, fn := range p.callbacks {
		fn.Release()
	}
}

func (p *progressLog) interfaceJS() value {
	return val(object{
		"publish": p.keep(func(a []value) any { return p.enqueue(a[0]) }),
		"report":  p.keep(p.report),
		"current": p.keep(func([]value) any { return p.current }),
		"flush":   p.keep(func([]value) any { return p.pending }),
	})
}

func runJob(args []value) any {
	request, signal, services := args[0], args[1], args[2]
	log := progressLog{
		current: val(object{
			"phase": "resolving", "percent": 0, "url": request.Get("url"), "format": request.Get("format"),
			"saved": 0, "failed": []any{}, "message": "Подключаюсь к SoundCloud…",
		}),
		pending: global.Get("Promise").Call("resolve"),
		notify:  services.Get("notify"),
	}
	defer log.release()
	task := job{request: request, signal: signal, services: services, progress: log.interfaceJS()}
	if err := attempt(task.process); err.Truthy() {
		task.finishError(err)
	}
	return nil
}
