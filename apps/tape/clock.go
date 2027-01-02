// How far this machine's clock is off, once a minute on the tape. A receive time is worth what the clock is worth,
// and lag between Kalshi and us is a few tenths of a millisecond.
//
// chronyd keeps the time of the machine and answers anybody on it over UDP on 127.0.0.1:323, which is what
// `chronyc tracking` uses too. The protocol is chrony's own (`candm.h` in its source), version 6, all numbers
// big-endian. Only the question "tracking" is asked. It changes nothing. The recorder before this one asks the same
// way: apps/recorder/src/clock/chrony.ts.
package main

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"net"
	"time"
)

const (
	chronyAddress = "127.0.0.1:323"
	clockEvery    = time.Minute
	// chronyd turns down a question that is shorter than its answer.
	chronySize = 104
)

// clockState is in microseconds. offset: this clock minus the true time, so above 0 a receive time is too late.
// bound: the most that the offset can be wrong by.
type clockState struct{ offset, bound float64 }

// chronyFloat is chrony's own number: 7 bits of exponent and 25 of coefficient, both with a sign.
func chronyFloat(b []byte) float64 {
	bits := int32(binary.BigEndian.Uint32(b))
	return float64(bits<<7>>7) * math.Pow(2, float64(bits>>25)-25)
}

func chronyQuestion(number uint32) []byte {
	q := make([]byte, chronySize)
	q[0], q[1] = 6, 1
	binary.BigEndian.PutUint16(q[4:], 33)
	binary.BigEndian.PutUint32(q[8:], number)
	return q
}

func readChrony(answer []byte, number uint32) (clockState, error) {
	if len(answer) < chronySize || answer[0] != 6 || answer[1] != 2 || binary.BigEndian.Uint32(answer[16:]) != number {
		return clockState{}, errors.New("chronyd sent something that is not an answer")
	}
	if status := binary.BigEndian.Uint16(answer[8:]); status != 0 || binary.BigEndian.Uint16(answer[6:]) != 5 {
		return clockState{}, fmt.Errorf("chronyd turned the question down with status %d", status)
	}
	if binary.BigEndian.Uint16(answer[54:]) == 3 {
		return clockState{}, errors.New("the clock is not synchronised")
	}
	micros := func(seconds float64) float64 { return math.Round(seconds*1e9) / 1e3 }
	// chronyd gives the correction that is still to be made, so the sign turns.
	return clockState{offset: micros(0 - chronyFloat(answer[68:])), bound: micros(chronyFloat(answer[96:]) + chronyFloat(answer[92:])/2)}, nil
}

func askChrony(address string, number uint32) (clockState, error) {
	conn, err := net.DialTimeout("udp", address, time.Second)
	if err != nil {
		return clockState{}, err
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(time.Second)); err != nil {
		return clockState{}, err
	}
	if _, err := conn.Write(chronyQuestion(number)); err != nil {
		return clockState{}, err
	}
	answer := make([]byte, 1024)
	n, err := conn.Read(answer)
	if err != nil {
		return clockState{}, err
	}
	return readChrony(answer[:n], number)
}

// watchClock gives a note now and every minute, for one stream of this process. `clock` has `offset_us` and
// `bound_us`, or `why` when chronyd does not say. A note that nobody takes is dropped.
func watchClock(ctx context.Context, address string, every time.Duration) <-chan frame {
	notes := make(chan frame, 1)
	go func() {
		for number := uint32(1); ; number++ {
			said := map[string]any{}
			if state, err := askChrony(address, number); err != nil {
				said["why"] = err.Error()
			} else {
				said["offset_us"], said["bound_us"] = state.offset, state.bound
			}
			select {
			case notes <- note(time.Now(), "clock", said):
			default:
			}
			if !sleep(ctx, every) {
				return
			}
		}
	}()
	return notes
}
