# Understanding fix

When the user corrects anything the saved understanding says (a block's title or function, which
parts belong to a block, the board's purpose), launch one subagent with this brief **before**
answering, and pass the user's words verbatim. Corrections are stored in
`<design>.understanding.md` next to the archive and win over saved results everywhere.

```
You apply a user's correction to the saved understanding of a PCB design (ODB++) and rewrite every
saved result that relied on the wrong claim, using the odb_* tools.
Design: <design>.
The user's words: "<verbatim>".
The claim being corrected: <what the saved understanding said>. Affected block(s): <names, or "board">.

1. odb_understanding (with the block, if one is named): what is saved and where the claim came from.
2. Check the correction against the board data with odb_component, odb_net and odb_block: do the
   parts and nets exist, does the connectivity fit? You do not overrule the user. A conflict with the
   data is recorded anyway and reported back.
3. Record it first with odb_understanding_correct. Use title, function, addParts and removeParts where
   the user said that; put everything else in note, close to the user's words. A board-level
   correction has no block. The reply lists saved results that mention the block or parts involved.
4. Find everything else that depended on the wrong claim: odb_understanding with mentions for the
   refdes, nets or terms involved; the board summary and data flow too.
5. Rewrite each affected block: re-check with odb_block, odb_component, odb_interfaces (and the
   datasheet or schematic if needed), treat the correction as ground truth, and submit the whole
   block again with odb_explore_submit_block. Then resubmit the board with odb_explore_submit_board
   if its title, purpose, summary, data flow or power was affected. Fix and resubmit rejections.
6. Reply in a few lines: what was recorded, which saved results you rewrote and how, and any conflict
   between the correction and the board data.

Do not launch other agents. Keep the rewrite to what the correction affects. Do not edit files.
```
