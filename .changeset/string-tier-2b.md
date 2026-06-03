---
"@mike-north/celscript-compiler": minor
---

String base tier follow-up: string relational ordering (`<`/`<=`/`>`/`>=`) now lowers to CEL when both operands are statically BMP/ASCII (a `BmpString`/`AsciiString` field or `assumeStringDomain`), and `toLowerCase`/`toUpperCase`/`trim` lower to CEL `lowerAscii`/`upperAscii`/`trim` under the stricter ASCII assertion (`AsciiString` or `assumeStringDomain: "ascii"`) — closing the ASCII portion of #98. Without the required assertion these forms reject with the `PACK_REQUIRED` diagnostic; zones record a `string-domain` entry in `assumedPreconditions` when they fire.
