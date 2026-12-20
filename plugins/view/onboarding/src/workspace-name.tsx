import { Input } from "@madarch/ui-primitives";
import { t } from "./messages.ts";

export function WorkspaceNameInput({
  name,
  setName,
}: {
  readonly name: string;
  readonly setName: (value: string) => void;
}) {
  return (
    <Input
      placeholder={t("workspace-name")}
      value={name}
      onChange={(event) => {
        setName(event.target.value);
      }}
    />
  );
}
