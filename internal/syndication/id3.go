package syndication

import (
	"bytes"
	"encoding/binary"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/rlommers/castdock/internal/podcast"
)

// ID3v2 chapter support follows the ID3v2.3/2.4 structure and the ID3v2
// Chapter Frame Addendum (CHAP and CTOC frames). Only text and link
// sub-frames are read; embedded images are skipped.

const id3HeaderSize = 10

const (
	id3FlagUnsynchronisation = 0x80
	id3FlagExtendedHeader    = 0x40
)

// id3TagSize returns the size of the tag body following a 10-byte ID3v2
// header, or false when header is not an ID3v2 header.
func id3TagSize(header []byte) (int, bool) {
	if len(header) < id3HeaderSize || string(header[:3]) != "ID3" || header[3] == 0xFF || header[4] == 0xFF {
		return 0, false
	}
	size, ok := syncsafe(header[6:10])
	return size, ok
}

func syncsafe(value []byte) (int, bool) {
	size := 0
	for _, part := range value {
		if part&0x80 != 0 {
			return 0, false
		}
		size = size<<7 | int(part)
	}
	return size, true
}

type id3Frame struct {
	id   string
	data []byte
}

// parseID3Chapters reads CHAP frames from a complete ID3v2 tag, header
// included. Tags without chapters, and ID3v2.2 tags, yield no chapters.
// Malformed frames end parsing with the chapters found so far: the tag is
// untrusted input and partial chapters are still useful.
func parseID3Chapters(tag []byte) ([]podcast.Chapter, error) {
	size, ok := id3TagSize(tag)
	if !ok {
		return nil, nil
	}
	major := tag[3]
	if major != 3 && major != 4 {
		return nil, nil
	}
	flags := tag[5]
	body := tag[id3HeaderSize:min(len(tag), id3HeaderSize+size)]
	if major == 3 && flags&id3FlagUnsynchronisation != 0 {
		body = removeUnsynchronisation(body)
	}
	if flags&id3FlagExtendedHeader != 0 {
		if len(body) < 4 {
			return nil, nil
		}
		var skip int
		if major == 3 {
			skip = 4 + int(binary.BigEndian.Uint32(body[:4]))
		} else {
			skip, ok = syncsafe(body[:4])
			if !ok {
				return nil, nil
			}
		}
		if skip < 4 || skip > len(body) {
			return nil, nil
		}
		body = body[skip:]
	}
	unsynchronisedFrames := major == 4 && flags&id3FlagUnsynchronisation != 0

	type chapterEntry struct {
		id      string
		chapter podcast.Chapter
	}
	var entries []chapterEntry
	listed := map[string]bool{}
	hasTableOfContents := false
	for _, frame := range parseID3Frames(body, major, unsynchronisedFrames) {
		switch frame.id {
		case "CHAP":
			id, chapter, ok := parseCHAP(frame.data, major)
			if ok {
				entries = append(entries, chapterEntry{id: id, chapter: chapter})
			}
		case "CTOC":
			children, ok := parseCTOC(frame.data)
			if ok {
				hasTableOfContents = true
				for _, child := range children {
					listed[child] = true
				}
			}
		}
	}
	// A table of contents that names chapters leaves unlisted chapters as
	// positions only, like Podcasting 2.0 "toc": false.
	useTableOfContents := false
	if hasTableOfContents {
		for _, entry := range entries {
			if listed[entry.id] {
				useTableOfContents = true
				break
			}
		}
	}
	chapters := make([]podcast.Chapter, 0, len(entries))
	for _, entry := range entries {
		chapter := entry.chapter
		chapter.Hidden = useTableOfContents && !listed[entry.id]
		chapters = append(chapters, chapter)
	}
	return chapters, nil
}

func parseID3Frames(data []byte, major byte, unsynchronised bool) []id3Frame {
	var frames []id3Frame
	for len(data) >= id3HeaderSize {
		if data[0] == 0 {
			break // padding
		}
		id := string(data[:4])
		if !validFrameID(id) {
			break
		}
		var size int
		if major == 4 {
			var ok bool
			size, ok = syncsafe(data[4:8])
			if !ok {
				// Some writers store ID3v2.4 frame sizes as plain integers.
				size = int(binary.BigEndian.Uint32(data[4:8]))
			}
		} else {
			size = int(binary.BigEndian.Uint32(data[4:8]))
		}
		formatFlags := data[9]
		data = data[id3HeaderSize:]
		if size < 0 || size > len(data) {
			break
		}
		payload := data[:size]
		data = data[size:]
		payload, ok := framePayload(payload, major, formatFlags, unsynchronised)
		if ok {
			frames = append(frames, id3Frame{id: id, data: payload})
		}
	}
	return frames
}

func validFrameID(id string) bool {
	for _, character := range []byte(id) {
		if (character < 'A' || character > 'Z') && (character < '0' || character > '9') {
			return false
		}
	}
	return true
}

// framePayload strips per-frame additions and reports false for frames that
// cannot be read without decompression or decryption.
func framePayload(payload []byte, major, formatFlags byte, unsynchronised bool) ([]byte, bool) {
	if major == 3 {
		if formatFlags&0xC0 != 0 { // compression or encryption
			return nil, false
		}
		if formatFlags&0x20 != 0 { // grouping identity
			if len(payload) < 1 {
				return nil, false
			}
			payload = payload[1:]
		}
		return payload, true
	}
	if formatFlags&0x0C != 0 { // compression or encryption
		return nil, false
	}
	if formatFlags&0x40 != 0 { // grouping identity
		if len(payload) < 1 {
			return nil, false
		}
		payload = payload[1:]
	}
	if formatFlags&0x01 != 0 { // data length indicator
		if len(payload) < 4 {
			return nil, false
		}
		payload = payload[4:]
	}
	if unsynchronised || formatFlags&0x02 != 0 {
		payload = removeUnsynchronisation(payload)
	}
	return payload, true
}

func removeUnsynchronisation(data []byte) []byte {
	if !bytes.Contains(data, []byte{0xFF, 0x00}) {
		return data
	}
	result := make([]byte, 0, len(data))
	for index := 0; index < len(data); index++ {
		result = append(result, data[index])
		if data[index] == 0xFF && index+1 < len(data) && data[index+1] == 0x00 {
			index++
		}
	}
	return result
}

func parseCHAP(data []byte, major byte) (string, podcast.Chapter, bool) {
	terminator := bytes.IndexByte(data, 0)
	if terminator < 0 || len(data) < terminator+1+16 {
		return "", podcast.Chapter{}, false
	}
	id := string(data[:terminator])
	times := data[terminator+1:]
	startMilliseconds := binary.BigEndian.Uint32(times[0:4])
	endMilliseconds := binary.BigEndian.Uint32(times[4:8])
	chapter := podcast.Chapter{StartSeconds: float64(startMilliseconds) / 1000}
	if endMilliseconds != 0xFFFFFFFF && endMilliseconds > startMilliseconds {
		end := float64(endMilliseconds) / 1000
		chapter.EndSeconds = &end
	}
	for _, frame := range parseID3Frames(times[16:], major, false) {
		switch frame.id {
		case "TIT2":
			if chapter.Title == "" && len(frame.data) > 0 {
				chapter.Title, _ = decodeID3Text(frame.data[0], frame.data[1:])
			}
		case "WXXX":
			if chapter.URL == "" && len(frame.data) > 0 {
				_, rest := decodeID3Text(frame.data[0], frame.data[1:])
				chapter.URL = latin1(rest)
			}
		}
	}
	return id, chapter, true
}

func parseCTOC(data []byte) ([]string, bool) {
	terminator := bytes.IndexByte(data, 0)
	if terminator < 0 || len(data) < terminator+3 {
		return nil, false
	}
	rest := data[terminator+1:]
	count := int(rest[1])
	rest = rest[2:]
	children := make([]string, 0, count)
	for range count {
		end := bytes.IndexByte(rest, 0)
		if end < 0 {
			return children, len(children) > 0
		}
		children = append(children, string(rest[:end]))
		rest = rest[end+1:]
	}
	return children, true
}

// decodeID3Text decodes one terminated (or final) string in the given ID3
// text encoding and returns it with the bytes that follow its terminator.
func decodeID3Text(encoding byte, data []byte) (string, []byte) {
	switch encoding {
	case 1, 2:
		end := len(data) &^ 1
		rest := []byte(nil)
		for index := 0; index+1 < len(data); index += 2 {
			if data[index] == 0 && data[index+1] == 0 {
				end = index
				rest = data[index+2:]
				break
			}
		}
		text := data[:end]
		bigEndian := encoding == 2
		if encoding == 1 && len(text) >= 2 {
			switch {
			case text[0] == 0xFE && text[1] == 0xFF:
				bigEndian, text = true, text[2:]
			case text[0] == 0xFF && text[1] == 0xFE:
				bigEndian, text = false, text[2:]
			}
		}
		units := make([]uint16, 0, len(text)/2)
		for index := 0; index+1 < len(text); index += 2 {
			if bigEndian {
				units = append(units, binary.BigEndian.Uint16(text[index:]))
			} else {
				units = append(units, binary.LittleEndian.Uint16(text[index:]))
			}
		}
		return string(utf16.Decode(units)), rest
	case 3:
		text, rest := splitAtNull(data)
		if !utf8.Valid(text) {
			return strings.ToValidUTF8(string(text), "�"), rest
		}
		return string(text), rest
	default:
		text, rest := splitAtNull(data)
		return latin1(text), rest
	}
}

func splitAtNull(data []byte) ([]byte, []byte) {
	if end := bytes.IndexByte(data, 0); end >= 0 {
		return data[:end], data[end+1:]
	}
	return data, nil
}

func latin1(data []byte) string {
	data, _ = splitAtNull(data)
	runes := make([]rune, len(data))
	for index, value := range data {
		runes[index] = rune(value)
	}
	return string(runes)
}
