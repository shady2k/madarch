export const FORM_ACTION_FIXTURES = [
  {
    name: "form-actions-wrapping",
    rule: "ui-arch/raw-form-action",
    passFiles: {
      "plugins/page/demo/src/browser.tsx": `export default function Demo({ ctx }: any) { const Form = ctx.component("ui.form"); const Actions = ctx.component("ui.form-actions"); const Button = ctx.component("ui.button"); return <Form><Actions><Button>Save</Button></Actions></Form>; }\n`,
    },
    failFiles: {
      "plugins/page/demo/src/browser.tsx": `export default function Demo({ ctx }: any) { const Form = ctx.component("ui.form"); const Button = ctx.component("ui.button"); return <Form><div><Button>Save</Button></div></Form>; }\n`,
    },
  },
  {
    name: "form-actions-conditional",
    rule: "ui-arch/raw-form-action",
    passFiles: {
      "plugins/page/demo/src/browser.tsx": `export default function Demo({ ctx, show }: any) { const Form = ctx.component("ui.form"); const FormActions = ctx.component("ui.form-actions"); const Button = ctx.component("ui.button"); return <Form>{show ? <FormActions><Button>Save</Button></FormActions> : null}</Form>; }\n`,
    },
    failFiles: {
      "plugins/page/demo/src/browser.tsx": `export default function Demo({ ctx, show }: any) { const Form = ctx.component("ui.form"); const Button = ctx.component("ui.button"); return <Form>{show ? <Button>Save</Button> : null}</Form>; }\n`,
    },
  },
  {
    name: "form-actions-local-wrapper-rejected",
    rule: "ui-arch/raw-form-action",
    passFiles: {
      "plugins/page/demo/src/browser.tsx": `export default function Demo({ ctx }: any) { const Form = ctx.component("ui.form"); const Actions = ctx.component("ui.form-actions"); const Button = ctx.component("ui.button"); return <Form><Actions><Button>Save</Button></Actions></Form>; }\n`,
    },
    failFiles: {
      "plugins/page/demo/src/browser.tsx": `function Actions({ children }: any) { return <div>{children}</div>; } export default function Demo({ ctx }: any) { const Form = ctx.component("ui.form"); const Button = ctx.component("ui.button"); return <Form><Actions><Button>Save</Button></Actions></Form>; }\n`,
    },
  },
  {
    name: "form-actions-imported-wrapper-rejected",
    rule: "ui-arch/raw-form-action",
    passFiles: {
      "plugins/page/demo/src/browser.tsx": `export default function Demo({ ctx }: any) { const Form = ctx.component("ui.form"); const Actions = ctx.component("ui.form-actions"); const Button = ctx.component("ui.button"); return <Form><Actions><Button>Save</Button></Actions></Form>; }\n`,
    },
    failFiles: {
      "plugins/page/demo/src/browser.tsx": `import { Actions } from "./actions"; export default function Demo({ ctx }: any) { const Form = ctx.component("ui.form"); const Button = ctx.component("ui.button"); return <Form><Actions><Button>Save</Button><Button>Cancel</Button></Actions></Form>; }\n`,
    },
  },
  {
    name: "form-actions-props-wrapper-rejected",
    rule: "ui-arch/raw-form-action",
    passFiles: {
      "plugins/page/demo/src/browser.tsx": `export default function Demo({ ctx }: any) { const Form = ctx.component("ui.form"); const Actions = ctx.component("ui.form-actions"); const Button = ctx.component("ui.button"); return <Form><Actions><Button>Save</Button></Actions></Form>; }\n`,
    },
    failFiles: {
      "plugins/page/demo/src/browser.tsx": `export default function Demo({ ctx, Actions }: any) { const Form = ctx.component("ui.form"); const Button = ctx.component("ui.button"); return <Form><Actions><Button>Save</Button><Button>Cancel</Button></Actions></Form>; }\n`,
    },
  },
];
