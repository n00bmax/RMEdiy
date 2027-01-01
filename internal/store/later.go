package store

import "sync"

var later sync.WaitGroup

// Later does work on a file without making the caller wait, for callers that must not.
func Later(work func()) { later.Go(work) }

// Settle waits until all of it is done, so a test can change where the files are.
func Settle() { later.Wait() }
