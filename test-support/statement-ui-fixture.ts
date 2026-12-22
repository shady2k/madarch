import statementEn from "../plugins/entity/statement/locales/en.json";
import statementRu from "../plugins/entity/statement/locales/ru.json";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { setup as baseSetup } from "../tests/statement-ui-fixture.ts";

export function setup() {
  const { context, calls } = baseSetup();
  const operations = [
    ...context.operations,
    {
      name: "statement.list",
      owner: "statement",
      description: "Statements",
      collection: {
        space: "Entities",
        label: "Statements",
        columns: ["name"],
        schemaOperation: "statement.schema",
        locales: { en: statementEn, ru: statementRu },
      },
    },
  ];
  return {
    context: {
      ...context,
      operations,
      props: { ...context.props, evidencePanel: PRODUCT_MANAGEMENT_PRESET.views.evidencePanel },
    },
    calls,
  };
}
