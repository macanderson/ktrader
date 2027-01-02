package main

import (
	"context"
	"encoding/binary"
	"encoding/hex"
	"net"
	"strings"
	"testing"
	"time"
)

// What chronyd 4.3 answered on 2 January 2027. `chronyc -c tracking` said at the same moment: 0.000001310 slow,
// root delay 0.000129766, root dispersion 0.000026914.
const chronyAnswer = "06020000002100050000000000000000123456780000000000000000a9fea97ba9fea97b0000000000000000000000000001000000020000000000006b385a6d0f4f35cadcafeca9dd23ffbadeb156720cbefb12f57ab499fc9ba090ea8811afe4e1b2990c80272a"

func chronyBytes(t *testing.T) []byte {
	answer, err := hex.DecodeString(chronyAnswer)
	if err != nil {
		t.Fatal(err)
	}
	return answer
}

func TestChronysAnswerIsReadAsChronycReadsIt(t *testing.T) {
	state, err := readChrony(chronyBytes(t), 0x12345678)
	// Slow is behind the true time, so below zero.
	if err != nil || state.offset != -1.311 || state.bound != 91.788 {
		t.Errorf("read %+v, %v, wanted -1.311 and 91.788 microseconds", state, err)
	}
	lost := chronyBytes(t)
	binary.BigEndian.PutUint16(lost[54:], 3)
	if _, err := readChrony(lost, 0x12345678); err == nil {
		t.Error("a clock that follows nothing has an offset")
	}
	for name, answer := range map[string][]byte{"cut short": chronyBytes(t)[:60], "nothing": nil} {
		if _, err := readChrony(answer, 0x12345678); err == nil {
			t.Errorf("%s is taken for an answer", name)
		}
	}
	if _, err := readChrony(chronyBytes(t), 7); err == nil {
		t.Error("the answer to another question is taken")
	}
}

func TestTheClocksErrorIsNotedAgainAndAgain(t *testing.T) {
	server, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	reply := chronyBytes(t)
	go func() {
		question := make([]byte, 1024)
		for {
			n, from, err := server.ReadFrom(question)
			if err != nil {
				return
			}
			if n == chronySize {
				copy(reply[16:20], question[8:12])
				_, _ = server.WriteTo(reply, from)
			}
		}
	}()
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	notes := watchClock(ctx, server.LocalAddr().String(), time.Millisecond)
	for range 2 {
		if line := string((<-notes).data); line != `{"bound_us":91.788,"event":"clock","offset_us":-1.311,"type":"tape"}` {
			t.Errorf("noted %s", line)
		}
	}
	if line := string((<-watchClock(ctx, "127.0.0.1:1", time.Hour)).data); !strings.Contains(line, `"why":`) || strings.Contains(line, "offset") {
		t.Errorf("without chronyd: %s", line)
	}
}
