package syndication

import (
	"encoding/binary"
	"os"
	"testing"
	"unicode/utf16"
)

// The fixture is the 2,981-byte ID3v2.3 tag (no audio) at the start of
// Accidental Tech Podcast episode 721, whose feed publishes no chapter tags.
func TestParseID3ChaptersFromRealWorldTag(t *testing.T) {
	tag, err := os.ReadFile("testdata/atp721-id3.bin")
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	chapters, err := parseID3Chapters(tag)
	if err != nil {
		t.Fatalf("parseID3Chapters() error = %v", err)
	}
	if len(chapters) != 16 {
		t.Fatalf("chapters = %d, want 16", len(chapters))
	}
	first, second, last := chapters[0], chapters[1], chapters[15]
	if first.Title != "The horror" || first.StartSeconds != 0 || first.EndSeconds == nil || *first.EndSeconds != 107.5 {
		t.Fatalf("first chapter = %+v", first)
	}
	if second.Title != "ATP gift memberships!" || second.URL != "https://atp.fm/gift" || second.StartSeconds != 107.5 {
		t.Fatalf("second chapter = %+v", second)
	}
	if last.Title != "Casey’s Tech-Support Corner" || last.StartSeconds != 5792.244 {
		t.Fatalf("last chapter = %+v", last)
	}
	for _, chapter := range chapters {
		if chapter.Hidden {
			t.Fatalf("chapter listed in the table of contents is hidden: %+v", chapter)
		}
	}
}

func TestParseID3ChaptersVersion4(t *testing.T) {
	utf16Title := []byte{1, 0xFF, 0xFE}
	for _, unit := range utf16.Encode([]rune("Grüße")) {
		utf16Title = binary.LittleEndian.AppendUint16(utf16Title, unit)
	}
	utf16Title = append(utf16Title, 0, 0)
	tag := id3Tag(4, 0,
		id3TestFrame(4, "TIT2", 0, append([]byte{3}, "Episode"...)),
		id3TestFrame(4, "CTOC", 0, ctocFrame("toc", "intro")),
		id3TestFrame(4, "CHAP", 0, chapFrame("intro", 0, 0xFFFFFFFF,
			id3TestFrame(4, "TIT2", 0, utf16Title),
			id3TestFrame(4, "WXXX", 0, append([]byte{0}, "label\x00https://example.com/intro"...)),
			id3TestFrame(4, "APIC", 0, make([]byte, 200)),
		)),
		// Per-frame unsynchronisation (0x02) with a data length indicator (0x01).
		id3TestFrame(4, "CHAP", 0x03, append([]byte{0, 0, 0, 0}, chapFrame("ad", 61_500, 120_000,
			id3TestFrame(4, "TIT2", 0, append([]byte{3}, "Sponsor ÿ"...)),
		)...)),
		id3TestFrame(4, "CHAP", 0x08, chapFrame("compressed", 1, 2)),
	)
	chapters, err := parseID3Chapters(tag)
	if err != nil {
		t.Fatalf("parseID3Chapters() error = %v", err)
	}
	if len(chapters) != 2 {
		t.Fatalf("chapters = %+v", chapters)
	}
	intro, ad := chapters[0], chapters[1]
	if intro.Title != "Grüße" || intro.URL != "https://example.com/intro" || intro.EndSeconds != nil || intro.Hidden {
		t.Fatalf("intro = %+v", intro)
	}
	if ad.Title != "Sponsor ÿ" || ad.StartSeconds != 61.5 || ad.EndSeconds == nil || *ad.EndSeconds != 120 || !ad.Hidden {
		t.Fatalf("ad = %+v", ad)
	}
}

func TestParseID3ChaptersVersion3Unsynchronised(t *testing.T) {
	body := id3TestFrame(3, "CHAP", 0, chapFrame("c", 0xFF00, 0xFFFF0000,
		id3TestFrame(3, "TIT2", 0, append([]byte{0}, "Caf\xe9"...)),
	))
	tag := id3Tag(3, id3FlagUnsynchronisation, applyUnsynchronisation(body))
	chapters, err := parseID3Chapters(tag)
	if err != nil || len(chapters) != 1 {
		t.Fatalf("parseID3Chapters() = %+v, %v", chapters, err)
	}
	if chapters[0].Title != "Café" || chapters[0].StartSeconds != 65.28 || chapters[0].Hidden {
		t.Fatalf("chapter = %+v", chapters[0])
	}
}

func TestParseID3ChaptersIgnoresOtherData(t *testing.T) {
	for name, data := range map[string][]byte{
		"empty":     nil,
		"no tag":    []byte("\xff\xfb\x90\x00 audio frames"),
		"version 2": id3Tag(2, 0),
		"truncated": id3Tag(3, 0, id3TestFrame(3, "CHAP", 0, []byte("c\x00short"))),
		"garbage":   id3Tag(4, 0, []byte("\x01\x02\x03\x04\xff\xff\xff\xff\x00\x00")),
	} {
		chapters, err := parseID3Chapters(data)
		if err != nil || len(chapters) != 0 {
			t.Errorf("%s: parseID3Chapters() = %+v, %v", name, chapters, err)
		}
	}
}

func id3Tag(version, flags byte, frames ...[]byte) []byte {
	var body []byte
	for _, frame := range frames {
		body = append(body, frame...)
	}
	body = append(body, make([]byte, 16)...) // padding
	tag := []byte{'I', 'D', '3', version, 0, flags}
	tag = append(tag, syncsafeBytes(len(body))...)
	return append(tag, body...)
}

func id3TestFrame(version byte, id string, formatFlags byte, data []byte) []byte {
	if version == 4 && formatFlags&0x02 != 0 {
		data = append(data[:4:4], applyUnsynchronisation(data[4:])...)
	}
	frame := []byte(id)
	if version == 4 {
		frame = append(frame, syncsafeBytes(len(data))...)
	} else {
		frame = binary.BigEndian.AppendUint32(frame, uint32(len(data)))
	}
	frame = append(frame, 0, formatFlags)
	return append(frame, data...)
}

func chapFrame(id string, startMilliseconds, endMilliseconds uint32, subFrames ...[]byte) []byte {
	data := append([]byte(id), 0)
	data = binary.BigEndian.AppendUint32(data, startMilliseconds)
	data = binary.BigEndian.AppendUint32(data, endMilliseconds)
	data = append(data, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF)
	for _, frame := range subFrames {
		data = append(data, frame...)
	}
	return data
}

func ctocFrame(id string, children ...string) []byte {
	data := append([]byte(id), 0, 0x03, byte(len(children)))
	for _, child := range children {
		data = append(append(data, child...), 0)
	}
	return data
}

func syncsafeBytes(size int) []byte {
	return []byte{byte(size >> 21 & 0x7F), byte(size >> 14 & 0x7F), byte(size >> 7 & 0x7F), byte(size & 0x7F)}
}

func applyUnsynchronisation(data []byte) []byte {
	var result []byte
	for index, value := range data {
		result = append(result, value)
		if value == 0xFF && (index+1 == len(data) || data[index+1] == 0 || data[index+1]&0xE0 == 0xE0) {
			result = append(result, 0)
		}
	}
	return result
}
