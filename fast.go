package main

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"os/exec"
	"time"
)

// Keep a single browser warm during a run. Return each freed slot to the
// scheduler immediately, so a slow site cannot hold up an entire batch.
func (e *Engine) serveBrowser(ctx context.Context) {
	for ctx.Err() == nil {
		if err := e.browserSession(ctx); err != nil {
			log.Print("browser session: ", err)
			select {
			case <-ctx.Done():
				return
			case <-time.After(10 * time.Second):
			}
		}
	}
}

type reply struct {
	ID    int
	Check Check
}

func (e *Engine) browserSession(parent context.Context) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	var cmd *exec.Cmd
	var stdin io.WriteCloser
	var send *json.Encoder
	results := make(chan reply, 6)
	active := map[int]task{}
	defer func() {
		if cmd == nil {
			return
		}
		stdin.Close()
		if len(active) > 0 {
			cancel()
		}
		cmd.Wait()
		for _, j := range active {
			if err := e.db.finish(j, Check{State: "unknown", Reason: "browser unavailable"}); err != nil {
				log.Print(err)
			}
		}
	}()
	next := 0
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	last := time.Now()
	for ctx.Err() == nil {
		for len(active) < 6 {
			// Keep two places for a newly submitted search. Allow the remaining
			// workers to drain background discoveries and scheduled rechecks.
			batch, err := e.db.claim(browserLane, 1, len(active) >= 4)
			if err != nil {
				return err
			}
			if len(batch) == 0 {
				break
			}
			j := batch[0]
			target := checkURL(j.v.Type, j.v.URL)
			if target == "" {
				if err = e.db.finish(j, Check{State: "unknown", Reason: "unsupported share URL"}); err != nil {
					return err
				}
				continue
			}
			if cmd == nil {
				c := exec.CommandContext(ctx, e.python, "scripts/drives.py", "--stream")
				if stdin, err = c.StdinPipe(); err != nil {
					return err
				}
				pipe, err := c.StdoutPipe()
				if err != nil {
					return err
				}
				if err = c.Start(); err != nil {
					e.db.finish(j, Check{State: "unknown", Reason: "browser unavailable"})
					return err
				}
				cmd = c
				send = json.NewEncoder(stdin)
				go func() {
					defer close(results)
					dec := json.NewDecoder(pipe)
					for {
						var result reply
						if dec.Decode(&result) != nil {
							return
						}
						select {
						case results <- result:
						case <-ctx.Done():
							return
						}
					}
				}()
				last = time.Now()
			}
			next++
			active[next] = j
			if err = send.Encode(driveJob{next, j.v.Type, target}); err != nil {
				return err
			}
		}
		select {
		case result, ok := <-results:
			if !ok {
				return io.ErrUnexpectedEOF
			}
			j, ok := active[result.ID]
			if !ok {
				continue
			}
			last = time.Now()
			if err := e.db.finish(j, result.Check); err != nil {
				return err
			}
			delete(active, result.ID)
		case <-e.db.wake[browserLane]:
		case <-ctx.Done():
			return nil
		case <-tick.C:
			if cmd != nil && len(active) == 0 && time.Since(last) > 20*time.Second {
				return nil
			}
			if len(active) > 0 && time.Since(last) > 65*time.Second {
				return context.DeadlineExceeded
			}
		}
	}
	return nil
}
