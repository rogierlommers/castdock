package podcast

import (
	"math"
	"strings"
	"testing"
)

func TestNormalizeChapters(t *testing.T) {
	end := 10.0
	backwards := 1.0
	chapters := NormalizeChapters([]Chapter{
		{StartSeconds: 30, Title: "  Third \n chapter "},
		{StartSeconds: 0, EndSeconds: &end, Title: "First", URL: "https://example.com/a", ImageURL: "ftp://example.com/a.png"},
		{StartSeconds: 0, Title: "First"},
		{StartSeconds: 5, EndSeconds: &backwards, Title: "Second", URL: "javascript:alert(1)"},
		{StartSeconds: -1, Title: "Negative"},
		{StartSeconds: math.NaN(), Title: "NaN"},
		{StartSeconds: math.Inf(1), Title: "Infinite"},
	})
	if len(chapters) != 3 {
		t.Fatalf("NormalizeChapters() = %+v", chapters)
	}
	if chapters[0].Title != "First" || chapters[0].EndSeconds == nil || chapters[0].URL != "https://example.com/a" || chapters[0].ImageURL != "" {
		t.Fatalf("first chapter = %+v", chapters[0])
	}
	if chapters[1].Title != "Second" || chapters[1].EndSeconds != nil || chapters[1].URL != "" {
		t.Fatalf("second chapter = %+v", chapters[1])
	}
	if chapters[2].Title != "Third chapter" {
		t.Fatalf("third chapter title = %q", chapters[2].Title)
	}
}

func TestNormalizeChaptersBoundsInput(t *testing.T) {
	input := make([]Chapter, MaxChapters+10)
	for index := range input {
		input[index] = Chapter{StartSeconds: float64(index), Title: strings.Repeat("é", MaxChapterTitleRunes+5)}
	}
	chapters := NormalizeChapters(input)
	if len(chapters) != MaxChapters {
		t.Fatalf("len = %d", len(chapters))
	}
	if got := len([]rune(chapters[0].Title)); got != MaxChapterTitleRunes {
		t.Fatalf("title runes = %d", got)
	}
	if link := safeLink("https://example.com/" + strings.Repeat("a", MaxChapterURLBytes)); link != "" {
		t.Fatalf("oversized link kept")
	}
}
