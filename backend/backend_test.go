//go:build js && wasm

package main

import (
	"encoding/binary"
	"math"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestNamesStayInsideFolder(t *testing.T) {
	for _, title := range []string{"..", "a/b", "LPT1", "ёж", strings.Repeat("🎧", 80)} {
		name := trackPath("A", title, "mp3", "../Записи", 2, 101)
		if !validPath([]value{val(name)}).(bool) || !utf8.ValidString(name) || !strings.HasPrefix(name, "Записи/003. ") {
			t.Errorf("Некорректный путь %q", name)
		}
	}
}

func TestID3Length(t *testing.T) {
	tag := id3(val(object{"artist": "Исполнитель", "title": strings.Repeat("я", 200)}))
	size := 0
	for _, b := range tag[6:10] {
		if b > 127 {
			t.Fatal("В размере ID3 установлен старший бит")
		}
		size = size*128 + int(b)
	}
	if size != len(tag)-10 {
		t.Fatalf("Заявлено %d, записано %d", size, len(tag)-10)
	}
	if string(tag[10:14]) != "TIT2" || binary.BigEndian.Uint32(tag[14:18]) != 403 {
		t.Fatal("Неверная длина UTF-16")
	}
}

func TestLargeRanges(t *testing.T) {
	for _, size := range []int64{1, blockSize - 1, blockSize, blockSize + 1, 1 << 31, maxVideoBytes} {
		var next int64
		blocks(size, func(start, end int64) {
			if start != next || end < start || end >= size || end-start >= blockSize {
				t.Fatalf("Некорректный диапазон %d–%d для %d байт", start, end, size)
			}
			next = end + 1
		})
		if next != size {
			t.Fatalf("Считано %d из %d", next, size)
		}
	}
}

func TestPCMClipping(t *testing.T) {
	samples := makeJS("Float32Array", []any{-2, -1, -0.5, 0, 0.5, 1, 2})
	result := pcm([]value{samples}).(value)
	for i, want := range []int{math.MinInt16, -32768, -16384, 0, 16384, 32767, math.MaxInt16} {
		if got := result.Index(i).Int(); got != want {
			t.Errorf("Отсчёт %d равен %d вместо %d", i, got, want)
		}
	}
}

func TestRangeOffsets(t *testing.T) {
	raw := "#EXTM3U\n#EXT-X-BYTERANGE:10@3000000000\na\n#EXT-X-BYTERANGE:10\na\n#EXT-X-ENDLIST"
	playlist := val(audioPlaylist([]value{val(raw), val("https://a.sndcdn.com/list")}))
	if got := str(playlist.Get("parts").Index(1), "range"); got != "bytes=3000000010-3000000019" {
		t.Fatal(got)
	}
}

func TestUntrustedMediaHosts(t *testing.T) {
	for _, url := range []string{"http://googlevideo.com/a", "https://badgooglevideo.com/a", "https://googlevideo.com.evil.example/a", "https://a@googlevideo.com/a"} {
		if got := mediaURL("video", url, undef); got != "" {
			t.Errorf("Принят посторонний адрес %s", got)
		}
	}
}
