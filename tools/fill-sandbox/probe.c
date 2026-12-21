#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <unistd.h>

int main(int argc, char **argv) {
  if (argc > 1) {
    puts("{\"unexpectedExec\":true}");
    return 0;
  }
  char path[4096];
  if (scanf("\"%4095[^\"]\"", path) != 1) return 1;
  const int file_denied = access(path, R_OK) != 0;
  const int socket_denied = socket(AF_INET, SOCK_STREAM, 0) < 0 && errno == EPERM;
  const int env_clear = getenv("MADARCH_FILL_TEST_SENTINEL") == NULL;
  execl("/worker", argv[0], "unexpected", NULL);
  const int exec_denied = errno == EPERM;
  printf("{\"fileDenied\":%d,\"socketDenied\":%d,\"envClear\":%d,\"execDenied\":%d}\n",
    file_denied, socket_denied, env_clear, exec_denied);
  return 0;
}
