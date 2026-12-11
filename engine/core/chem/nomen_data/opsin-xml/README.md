# OPSIN 规则词表（原样收录）

来源：OPSIN 2.10.0 的 `src/main/resources/uk/ac/cam/ch/opsin/res/` 规则文件。
上游：https://github.com/dan2097/opsin ，许可证 MIT（Copyright © Daniel Lowe 等）。

共 48 个文件、约 524 KB。这些 XML 是**机器可读的命名规则词典**：后缀表、
词干表、倍乘词、杂环词干、可拆分前缀、正则切词规则都在里面，不是代码。

`chem_name(action="rule", query="suffix")` 直接在这份文件上做子串检索，所以
"这个后缀怎么拼""杂环词干有哪些"可以离线回答，不需要起 Java。

未做任何修改，逐字节照抄。升级时按上游同名文件整份替换即可。
