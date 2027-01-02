import { locales, t } from "./messages.ts";

const verifiableTargets = [
  "requirement",
  "use-case",
  "rule",
  "statement",
  "adr",
  "task",
  "milestone",
  "component",
  "contract",
  "api-operation",
  "service",
  "module",
] as const;

export const schema = {
  dag: "dependencies",
  prefix: "acceptance-criterion",
  sources: ["istqb.glossary.acceptance-criteria"],
  catalogId: "istqb.acceptance-criterion",
  kind: "istqb.acceptance-criterion",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "AC",
  titleField: "statement",
  fields: {
    identifier: {
      type: "text",
    },
    statement: {
      type: "text",
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          statement: "Give the setup, one action, and the observable outcome (Given/When/Then).",
        },
        avoid: [
          "Do not repeat the requirement without a concrete scenario.",
          "Do not write “works correctly”; name the evidence of success.",
        ],
        example:
          "docToolchain EARS-6: Given generateHTML.groovy already exists in the project scripts directory, when the user runs dtcw copyTask generateHTML, then it aborts and the file is unchanged.",
      },
      ru: {
        hints: {
          statement: "Опишите исходное состояние, одно действие и наблюдаемый исход (Дано/Когда/Тогда).",
        },
        avoid: [
          "Не повторяйте требование без конкретного сценария.",
          "Не пишите «работает корректно»: укажите, по чему судить об успехе.",
        ],
        example:
          "docToolchain, EARS-6: дано — в каталоге скриптов проекта уже есть generateHTML.groovy; когда пользователь запускает dtcw copyTask generateHTML; тогда команда прерывается, а файл остаётся неизменным.",
      },
    },
  },
  key: ["identifier"],
  grounding: {
    strictAutomationDraft: true,
    blocks: [{ field: "statement", kind: "field", required: true }],
  },
  relations: {
    exact: [
      ...verifiableTargets.map(
        (target) =>
          ({
            relation: "verifies",
            to: target,
            labels: { en: ["Verifies", "Verified by"], ru: ["Проверяет", "Проверяется"] },
          }) as const,
      ),
    ],
    out: ["verifies", "has-statement"],
    in: ["checks"],
    required: {
      verifies: { target: verifiableTargets, count: 1 },
    },
  },
} as const;
