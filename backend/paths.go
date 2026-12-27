//go:build js && wasm

package main

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

var reserved = regexp.MustCompile("(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])([.]|$)")

func forbidden(r rune) bool {
	return r < 32 || r == 127 || strings.ContainsRune("/\\:*?\"<>|", r)
}

func safeName(name, fallback string) string {
	name = strings.Map(func(r rune) rune {
		if forbidden(r) || r == '\ufeff' {
			return ' '
		}
		return r
	}, name)
	name = strings.Trim(strings.Join(strings.Fields(name), " "), ". ")
	// Некоторые файловые системы ограничивают длину в байтах.
	// Откатываемся до начала буквы, если граница прошла внутри неё.
	if len(name) > 96 {
		end := 96
		for !utf8.RuneStart(name[end]) {
			end--
		}
		name = strings.TrimRight(name[:end], ". ")
	}
	if name == "" {
		name = fallback
	}
	if reserved.MatchString(name) {
		return "_" + name
	}
	return name
}

func cleanName(args []value) any { return safeName(text(args[0]), text(args[1])) }

func trackPath(artist, title, ext, album string, index, total int) string {
	name := safeName(artist, "SoundCloud") + " — " + safeName(title, "Track") + "." + ext
	if album == "" {
		return name
	}
	width := max(2, len(strconv.Itoa(total)))
	return fmt.Sprintf("%s/%0*d. %s", safeName(album, "Playlist"), width, index+1, name)
}

func downloadPath(args []value) any {
	return trackPath(text(args[0]), text(args[1]), text(args[2]), text(args[3]), args[4].Int(), args[5].Int())
}

func validPath(args []value) any {
	path := text(args[0])
	if !strings.HasSuffix(path, ".mp3") && !strings.HasSuffix(path, ".m4a") {
		return false
	}
	parts := strings.Split(path, "/")
	if len(parts) > 2 {
		return false
	}
	for _, part := range parts {
		if part == "" || strings.Trim(part, ". ") != part || strings.IndexFunc(part, forbidden) >= 0 {
			return false
		}
	}
	return true
}
