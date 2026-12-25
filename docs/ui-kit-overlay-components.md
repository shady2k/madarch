# UI Kit overlays: `ui.dropdown-menu` и `ui.tooltip`

Новые примитивы W1-4 (ALX-5513) на Radix: общие меню действий/выбора и подсказки поверх `ui.button`/`ui.icon`, без импортов между плагинами `plugins/ui/*`.

## Контракты (`@madarch/contract-ui`)

### `ui.dropdown-menu` — `UiDropdownMenuProps`

- `label` — доступное имя меню (обязательно), `labelled` включает его в видимый текст триггера.
- `items: UiDropdownMenuItem[]` — `id`, `label`, опционально `description`, `icon`, `shortcut`, `disabled`, `separatorBefore`.
- `value` — режим выбора (`RadioItem`, `onSelect(id)`); без `value` пункты работают как действия (`Item`, `onSelect(id)`).
- `onSelect(id)`, `open`, `defaultOpen`, `onOpenChange`, `modal`.
- `trigger` — свой `ReactElement` вместо стандартного `ui.button`; `triggerLabel`, `className` для стандартного триггера.
- `disabled`, `disabledReason` — блокируют открытие, причина доступна через `aria-describedby`/`title` кнопки.
- `align`, `side`, `sideOffset`, `contentClassName`, `testId`.

Пункты получают `data-testid="${testId}-${item.id}"`. Содержимое рендерится в портал с классом `wiki-menu-layer` и токенами темы.

### `ui.tooltip` — `UiTooltipProps`

- `content` (или fallback `title`/`label`) — текст подсказки.
- `children` или `trigger` — элемент-триггер; для простого текста создаётся фокусируемый `span.ui-tooltip-trigger`.
- `side`, `align`, `sideOffset`, `delayDuration`, `open`, `defaultOpen`, `onOpenChange`.
- `disabled` — возвращает только триггер без портала.
- `testId` — `data-testid` на содержимом подсказки.

## Проводка в страницах

- `plugins/page/catalog/src/list-parts.tsx` переведён на `ui.dropdown-menu` (статус-фильтр) и `ui.tooltip` (счётчики записей). `ui.choice-menu` остаётся отдельным примитивом для существующих radio-селектов.
- Обязательно добавляйте оба токена в `madarch.provides` плагина-потребителя и в `apps/madarch/package.json`/`web-plugins.ts` только если плагин реально использует компонент.

## Готовая проводка для `provenance-badge` (не входит в W1-4)

`plugins/ui/provenance-badge` редактируется в W1-2, поэтому здесь не менялся. Когда W1-2 будет готов, локальный `GlossaryControl` можно заменить на общий тултип:

```tsx
import type { UiButtonProps, UiTooltipProps } from "@madarch/contract-ui";

function GlossaryControl({ ctx, term, initialDef }: Props): ReactElement {
  const tipId = `glossary-tip-${ctx.instanceId}`;
  const { open, definition, show } = useGlossaryState(ctx, term, initialDef);
  const Button = ctx.component<UiButtonProps>("ui.button");
  const Tooltip = ctx.component<UiTooltipProps>("ui.tooltip");
  return (
    <Tooltip content={definition} open={open} onOpenChange={show} testId={tipId}>
      <Button
        type="button"
        variant="link"
        size="content"
        className="ui-glossary-term"
        aria-describedby={tipId}
        aria-expanded={open ? "true" : "false"}
      >
        {term}
      </Button>
    </Tooltip>
  );
}
```

При переходе нужно добавить `"ui.tooltip"` в `provides` `plugins/ui/provenance-badge/package.json` и удалить локальный `span[role=tooltip]`/`makeGlossaryHandlers`: за открытие/закрытие по hover, focus и Escape отвечает Radix, а `onOpenChange={show}` сохраняет ленивую загрузку глоссария.

`ui.dropdown-menu` для страницы настроек (`plugins/page/settings/src/admin-plugins.tsx`) подключается аналогично: `const Dropdown = ctx.component<UiDropdownMenuProps>("ui.dropdown-menu")`, `label`, `items`, `onSelect` и `trigger` при необходимости своей кнопки.
