//go:build js && wasm

package main

import (
	"encoding/binary"
	"fmt"
	"math"
	"strings"
	"syscall/js"
)

func init() {
	operations["convertRutube"] = convertRutube
	operations["mux"] = mux
	operations["convertMP3"] = convertMP3
	immediate["pcm"] = pcm
	immediate["metadata"] = metadata
}

func convertRutube(a []value) any {
	media, input, title, target, signal, progress := a[0], a[1], a[2], a[3], a[4], a[5]
	defer input.Call("dispose")
	var conversion value
	aborted(signal)
	cancel := callback(func([]value) any {
		input.Call("dispose")
		if conversion.Truthy() {
			go ignore(func() { wait(conversion, "cancel") })
		}
		return nil
	})
	defer cancel.Release()
	signal.Call("addEventListener", "abort", cancel, object{"once": true})
	defer signal.Call("removeEventListener", "abort", cancel)
	video := wait(input, "getPrimaryVideoTrack")
	audio := wait(input, "getPrimaryAudioTrack")
	if !video.Truthy() || !audio.Truthy() {
		panic("Rutube не предоставил видео и звук для выбранного качества.")
	}
	mp4 := media.Get("Mp4OutputFormat").New(object{"fastStart": "fragmented"})
	if !mp4.Call("getSupportedVideoCodecs").Call("includes", wait(video, "getCodec")).Bool() ||
		!mp4.Call("getSupportedAudioCodecs").Call("includes", wait(audio, "getCodec")).Bool() {
		panic("Кодеки выбранного качества нельзя сохранить в MP4.")
	}
	output := media.Get("Output").New(object{
		"format": mp4, "target": media.Get("AppendOnlyStreamTarget").New(target.Get("stream")),
	})
	conversion = wait(media.Get("Conversion"), "init", object{
		"input": input, "output": output, "tracks": "primary", "tags": object{"title": title}, "showWarnings": false,
	})
	if !yes(conversion, "isValid") {
		panic("Не удалось собрать видео со звуком.")
	}
	for _, discard := range list(conversion.Get("discardedTracks")) {
		track := discard.Get("track")
		if track.Equal(video) || track.Equal(audio) {
			panic("Не удалось собрать видео со звуком.")
		}
	}
	report := callback(func(args []value) any { progress.Invoke(args[0], target.Call("bytes")); return nil })
	defer report.Release()
	conversion.Set("onProgress", report)
	aborted(signal)
	wait(conversion, "execute")
	aborted(signal)
	return nil
}

func mux(a []value) any {
	media, picture, sound, choice, write := a[0], a[1], a[2], a[3], a[4]
	defer picture.Call("dispose")
	defer sound.Call("dispose")
	video := wait(picture, "getPrimaryVideoTrack")
	audio := wait(sound, "getPrimaryAudioTrack")
	if !video.Truthy() || !audio.Truthy() {
		panic("В потоке отсутствует видео или звук.")
	}
	if yes(choice, "height") && number(wait(video, "getDisplayHeight")) != num(choice, "height") {
		panic("Плеер изменил разрешение.")
	}
	stream := makeJS("WritableStream", object{"write": write})
	output := media.Get("Output").New(object{
		"format": media.Get("Mp4OutputFormat").New(object{"fastStart": "fragmented"}),
		"target": media.Get("AppendOnlyStreamTarget").New(stream, object{"chunked": true, "chunkSize": 1 << 20}),
	})
	videoOut := media.Get("EncodedVideoPacketSource").New(wait(video, "getCodec"))
	audioOut := media.Get("EncodedAudioPacketSource").New(wait(audio, "getCodec"))
	output.Call("addVideoTrack", videoOut)
	output.Call("addAudioTrack", audioOut)
	wait(output, "start")
	// Мультиплексор может ждать вторую дорожку. Обе передаются одновременно.
	duration := num(choice, "duration")
	parallel(2, 2, func(i int) {
		if i == 0 {
			copyPackets(media, video, videoOut, duration, "Видео")
		} else {
			copyPackets(media, audio, audioOut, duration, "Звук")
		}
	}, func(value) { ignore(func() { wait(output, "cancel") }) })
	wait(output, "finalize")
	return nil
}

func copyPackets(media, track, out value, duration float64, label string) {
	packets := media.Get("EncodedPacketSink").New(track).Call("packets")
	metadata := val(object{"decoderConfig": wait(track, "getDecoderConfig")})
	end := 0.0
	for {
		item := wait(packets, "next")
		if yes(item, "done") {
			break
		}
		packet := item.Get("value")
		timestamp := num(packet, "timestamp")
		if duration > 0 && timestamp > end+0.5 {
			panic(fmt.Sprintf("%s — пропуск с %.2f до %.2f", label, end, timestamp))
		}
		end = max(end, timestamp+num(packet, "duration"))
		wait(out, "add", packet, metadata)
		metadata = undef
	}
	if duration > 0 && math.Abs(end-duration) > 1 {
		panic(fmt.Sprintf("%s — получено %.2f из %.2f с.", label, end, duration))
	}
	out.Call("close")
}

func convertMP3(a []value) any {
	blob, signal, report := a[0], a[1], a[2]
	aborted(signal)
	decoder := makeJS("OfflineAudioContext", 2, 1, 44100)
	var samples value
	err := attempt(func() { samples = wait(decoder, "decodeAudioData", wait(blob, "arrayBuffer")) })
	aborted(signal)
	if err.Truthy() {
		panic("Chrome не смог прочитать аудио. Попробуй скачать в M4A.")
	}
	if num(samples, "sampleRate") != 44100 {
		ctx := makeJS("OfflineAudioContext", min(2, num(samples, "numberOfChannels")), math.Ceil(num(samples, "duration")*44100), 44100)
		source := ctx.Call("createBufferSource")
		source.Set("buffer", samples)
		source.Call("connect", ctx.Get("destination"))
		source.Call("start")
		samples = wait(ctx, "startRendering")
	}
	aborted(signal)
	return encodeBuffer(samples, signal, report)
}

// Web Audio работает с float32. Преобразуем кадр целиком, чтобы не
// пересекать границу JS и Go на каждом отсчёте.
func pcm(a []value) any {
	data := a[0]
	raw := makeJS("Uint8Array", data.Get("buffer"), data.Get("byteOffset"), data.Get("byteLength"))
	frame := make([]byte, raw.Length())
	js.CopyBytesToGo(frame, raw)
	for i := 0; i < len(frame)/4; i++ {
		pos := 4 * i
		bits := binary.LittleEndian.Uint32(frame[pos:])
		sample := min(1.0, max(-1.0, float64(math.Float32frombits(bits))))
		scale := 32767.0
		if sample < 0 {
			scale = 32768
		}
		n := int16(math.Floor(sample*scale + 0.5))
		frame[2*i] = byte(n)
		frame[2*i+1] = byte(n >> 8)
	}
	return makeJS("Int16Array", bytesToJS(frame[:len(frame)/2]).Get("buffer"))
}

func metadata(a []value) any {
	result := []any{}
	for _, name := range []string{"title", "artist", "album", "track"} {
		label := []rune(strings.ReplaceAll(str(a[0], name), "\x00", " "))
		if len(label) > 0 {
			result = append(result, "-metadata", name+"="+string(label[:min(4096, len(label))]))
		}
	}
	return result
}
