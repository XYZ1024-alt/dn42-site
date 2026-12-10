//go:build !unix

package agent

import "os/exec"

func configureCommandProcess(cmd *exec.Cmd) {
	cmd.WaitDelay = subprocessWaitDelay
}
