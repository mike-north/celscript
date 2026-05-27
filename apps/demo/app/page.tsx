import { PlaygroundLoader } from "../components/playground-loader";
import { DEFAULT_TEMPLATE } from "../lib/templates";

export default function HomePage() {
  return (
    <PlaygroundLoader
      initialContext={DEFAULT_TEMPLATE.context}
      initialBody={DEFAULT_TEMPLATE.body}
      initialMode={DEFAULT_TEMPLATE.mode}
    />
  );
}
