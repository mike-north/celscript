import { Playground } from "../components/playground";
import { DEFAULT_TEMPLATE } from "../lib/templates";

export default function HomePage() {
  return (
    <Playground
      initialContext={DEFAULT_TEMPLATE.context}
      initialBody={DEFAULT_TEMPLATE.body}
      initialMode={DEFAULT_TEMPLATE.mode}
    />
  );
}
