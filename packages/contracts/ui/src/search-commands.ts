export interface UiSearchCommand {
  readonly id: string;
  readonly label: () => string;
  readonly run: () => void;
}

const commands = new Map<string, UiSearchCommand>();
const listeners = new Set<() => void>();
let snapshot: readonly UiSearchCommand[] = [];
function publish() {
  snapshot = [...commands.values()];
  for (const listener of listeners) listener();
}

export const searchCommands = {
  read: () => snapshot,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  register(command: UiSearchCommand) {
    commands.set(command.id, command);
    publish();
    return () => {
      if (commands.get(command.id) !== command) return;
      commands.delete(command.id);
      publish();
    };
  },
};
