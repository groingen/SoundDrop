//go:build js && wasm

package main

import (
	"encoding/binary"
	"fmt"
	"strings"
	"unicode/utf16"
)

func init() {
	operations["tagMP3"] = tagMP3
	operations["writeTrack"] = writeTrack
	operations["folder"] = func(a []value) any {
		folder := invoke(a[0])
		if folder.Truthy() && wait(folder, "queryPermission", object{"mode": "readwrite"}).String() != "granted" {
			panic("Chrome просит снова разрешить запись. Открой «Папка сохранения» в SoundDrop.")
		}
		return folder
	}
}

// В ID3v2.3 длина кадра хранится обычным 32-битным числом,
// а заголовок всего тега использует лишь семь бит каждого байта.
func id3(tags value) []byte {
	data := []byte{'I', 'D', '3', 3, 0, 0, 0, 0, 0, 0}
	for _, pair := range [][2]string{{"TIT2", "title"}, {"TPE1", "artist"}, {"TALB", "album"}, {"TRCK", "track"}} {
		label := str(tags, pair[1])
		if label == "" {
			continue
		}
		units := utf16.Encode([]rune(strings.ReplaceAll(label, "\x00", " ")))
		if len(units) > 4096 {
			units = units[:4096]
			if utf16.IsSurrogate(rune(units[4095])) && units[4095] < 0xdc00 {
				units = units[:4095]
			}
		}
		data = append(data, pair[0]...)
		data = binary.BigEndian.AppendUint32(data, uint32(3+2*len(units)))
		data = append(data, 0, 0, 1, 255, 254)
		for _, unit := range units {
			data = binary.LittleEndian.AppendUint16(data, unit)
		}
	}
	size := len(data) - 10
	for i := 9; i >= 6; i-- {
		data[i] = byte(size & 127)
		size >>= 7
	}
	return data
}

func oldTagSize(blob value) int {
	head := makeJS("Uint8Array", wait(blob.Call("slice", 0, 10), "arrayBuffer"))
	if head.Length() != 10 {
		return 0
	}
	var b [10]byte
	for i := range b {
		b[i] = byte(head.Index(i).Int())
	}
	if string(b[:3]) != "ID3" || b[3] < 2 || b[3] > 4 {
		return 0
	}
	size := 0
	for _, part := range b[6:] {
		if part > 127 {
			return 0
		}
		size = size*128 + int(part)
	}
	size += 10
	if b[3] == 4 && b[5]&16 != 0 {
		size += 10
	}
	if float64(size) >= num(blob, "size") {
		return 0
	}
	return size
}

func tagMP3(a []value) any {
	blob := a[0]
	tag := bytesToJS(id3(a[1]))
	return makeJS("Blob", []any{tag, blob.Call("slice", oldTagSize(blob))}, object{"type": "audio/mpeg"})
}

func availableName(dir value, filename string, signal value) string {
	dot := strings.LastIndexByte(filename, '.')
	for suffix := 0; ; suffix++ {
		aborted(signal)
		name := filename
		if suffix > 0 {
			name = fmt.Sprintf("%s (%d)%s", filename[:dot], suffix, filename[dot:])
		}
		err := attempt(func() { wait(dir, "getFileHandle", name) })
		if !err.Truthy() {
			continue
		}
		switch str(err, "name") {
		case "NotFoundError":
			return name
		case "TypeMismatchError":
			continue
		default:
			raise(err)
		}
	}
}

func writeTrack(a []value) any {
	root, path, blob, signal := a[0], text(a[1]), a[2], a[3]
	aborted(signal)
	if !validPath([]value{a[1]}).(bool) {
		panic("Неверное имя файла.")
	}
	folder, filename, nested := strings.Cut(path, "/")
	dir := root
	if nested {
		dir = wait(root, "getDirectoryHandle", folder, object{"create": true})
	} else {
		filename = path
	}
	name := availableName(dir, filename, signal)
	aborted(signal)
	file := wait(dir, "getFileHandle", name, object{"create": true})
	committed := false
	defer func() {
		if !committed {
			ignore(func() { wait(dir, "removeEntry", name) })
		}
	}()
	writer := wait(file, "createWritable")
	stop := callback(func([]value) any {
		go ignore(func() { wait(writer, "abort", signal.Get("reason")) })
		return nil
	})
	defer stop.Release()
	signal.Call("addEventListener", "abort", stop, object{"once": true})
	defer signal.Call("removeEventListener", "abort", stop)
	defer func() {
		if !committed {
			ignore(func() { wait(writer, "abort") })
		}
	}()
	aborted(signal)
	wait(writer, "write", blob)
	aborted(signal)
	wait(writer, "close")
	committed = true
	if nested {
		return folder + "/" + name
	}
	return name
}
