import { parseFragment, serialize, Tokenizer, type DefaultTreeAdapterTypes } from "parse5";

const allowed = new Set(["p", "br", "strong", "em", "b", "i", "ul", "ol", "li", "a", "h2", "h3", "blockquote", "pre", "code", "hr"]);

/** Validate and serialize supported HTML; comments are omitted from output. */
export function renderDescription(source: string): string {
  const errors: string[] = [];
  // Fragment parsing can discard document tags before they reach the tree.
  // Inspect tokens as well so an unsupported element is never silently lost.
  const tokenizer = new Tokenizer({}, {
    onStartTag: token => { if (!allowed.has(token.tagName)) errors.push(`Unsupported HTML element: ${token.tagName}`); },
    onEndTag: token => { if (!allowed.has(token.tagName)) errors.push(`Unsupported HTML element: ${token.tagName}`); },
    onDoctype: () => errors.push("HTML doctype is unsupported"),
    onComment: () => {}, onEof: () => {}, onCharacter: () => {},
    onNullCharacter: () => errors.push("Invalid null character"), onWhitespaceCharacter: () => {},
  });
  tokenizer.write(source, true);
  const fragment = parseFragment(source, { onParseError: error => errors.push(error.code) });
  function visit(parent: DefaultTreeAdapterTypes.ParentNode): void {
    parent.childNodes = parent.childNodes.filter(node => node.nodeName !== "#comment");
    for (const node of parent.childNodes) {
      if (node.nodeName === "#text") continue;
      if (!("tagName" in node)) { errors.push(`Unsupported HTML node: ${node.nodeName}`); continue; }
      if (node.namespaceURI !== "http://www.w3.org/1999/xhtml" || !allowed.has(node.tagName)) {
        errors.push(`Unsupported HTML element: ${node.tagName}`);
      }
      for (const attribute of node.attrs) {
        if (node.tagName !== "a" || attribute.name !== "href" || attribute.namespace) {
          errors.push(`Unsupported attribute ${attribute.name} on ${node.tagName}`);
        } else {
          try { if (new URL(attribute.value).protocol !== "https:") throw new Error(); }
          catch { errors.push("Link href must be an absolute HTTPS URL"); }
        }
      }
      visit(node);
    }
  }
  visit(fragment);
  if (errors.length) throw new Error(errors.join("; "));
  return serialize(fragment);
}

/** Flatten unsupported wrappers and retain only links the normal renderer accepts. */
export function importDescription(source: string, warnings: string[], converted?: (message:string,routine:boolean)=>void): string {
  const fragment = parseFragment(source);
  const removed = new Set<string>();
  function clean(parent: DefaultTreeAdapterTypes.ParentNode): void {
    parent.childNodes = parent.childNodes.flatMap((node): DefaultTreeAdapterTypes.ChildNode[] => {
      if (node.nodeName === "#text") return [node];
      if (!("tagName" in node)) return [];
      const tag = node.tagName;
      if (["script", "style", "template"].includes(tag)) { removed.add(tag); return []; }
      clean(node);
      if (!allowed.has(tag) || node.namespaceURI !== "http://www.w3.org/1999/xhtml") {
        removed.add(tag);
        if (["div", "section", "article", "h1", "h4", "h5", "h6"].includes(tag)) {
          node.tagName = node.nodeName = "p";
        } else return node.childNodes;
      }
      node.attrs = node.attrs.filter(attr => {
        if (tag === "a" && attr.name === "href" && !attr.namespace && URL.canParse(attr.value)
            && new URL(attr.value).protocol === "https:") return true;
        removed.add(tag + "." + attr.name);
        return false;
      });
      return tag === "a" && !node.attrs.length ? node.childNodes : [node];
    });
  }
  clean(fragment);
  if (removed.size) {
    const message="Converted or removed HTML: "+[...removed].join(", ");
    if (converted) converted(message,[...removed].every(key=>key==="a.target" || key==="a.rel"));
    else warnings.push(message);
  }
  return renderDescription(serialize(fragment));
}
