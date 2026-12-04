// Tools for an orchestrator's own subagents when the ODB++ tools run without
// OpenCode (src/standalone.ts, skills/odbplusplus). Inside OpenCode the plugin
// starts odb-mapper and odb-part itself and their tools find the run by
// session; here there is no such run, so the same tools take the design and
// part as arguments and keep results in the same stores (mapping overlay,
// part notes), where the read tools and later OpenCode sessions see them.

import { naturalCompare } from "./board.ts"
import { extractSection, outline, pageRange, searchPages } from "./datasheet.ts"
import { componentDetail } from "./format.ts"
import { distinctValues } from "./mapping/profile.ts"
import { outputShape, type MappingOutput } from "./mapping/schema.ts"
import { formatValidation } from "./mapping/validate.ts"
import { notesSummary } from "./part/notes.ts"
import type { PartService } from "./part/agent.ts"
import type { DesignStore } from "./store.ts"
import { tool } from "./tool.ts"
import { notFound } from "./tools.ts"

const z = tool.schema
const designArg = z.string().optional().describe("ODB++ archive name (extension optional) or path. Optional when there is only one.")
const refdesArg = z.string().describe("Reference designator of the part")

export function createExternalTools(store: DesignStore, part: PartService) {
  /** The part a call is about, with its notes and datasheet loaded. */
  const partRun = async (design: string | undefined, refdes: string, question = "") => {
    const h = store.handle(design)
    const c = h.board.findComponent(refdes)
    if (!c) return { error: notFound(h.board.components.keys(), refdes, "component") }
    return { board: h.board, c, ...(await part.external(h.board, c, { stem: h.stem, fingerprint: h.fingerprint }, question)) }
  }

  return {
    // ---- property mapping (the odb-mapper workflow, skills/odbplusplus/references/mapping.md)

    odb_mapping_profile: tool({
      description:
        "Mapping work: the design profile a mapping is built from (properties with sample values, part names, refdes " +
        "classes, test point and rail candidates, current coverage and detected gaps), or one top-level section of it.",
      args: {
        design: designArg,
        section: z.string().optional().describe("Top-level key, e.g. 'properties', 'gaps', 'current'"),
      },
      async execute(args) {
        const input = store.mapping.profile(store.handle(args.design))
        const value = args.section ? (input as unknown as Record<string, unknown>)[args.section] : input
        return JSON.stringify(value ?? `No section ${args.section}. Sections: ${Object.keys(input).join(", ")}`)
      },
    }),

    odb_mapping_values: tool({
      description:
        "Mapping work: all distinct values of one component property, or of the part name or package, with counts " +
        "and up to three refdes each. Optionally only for one refdes prefix (e.g. 'U', 'FMU-').",
      args: {
        design: designArg,
        property: z.string().optional().describe("Property name"),
        attribute: z.enum(["part", "package"]).optional().describe("Instead of a property"),
        prefix: z.string().optional().describe("Refdes prefix as in refdesClasses"),
      },
      async execute(args) {
        if (!args.property && !args.attribute) return "Pass property or attribute."
        const rows = distinctValues(store.handle(args.design).board, args)
        return rows.length ? rows.map((r) => `${r.value} | ${r.count} | ${r.refDes.join(", ")}`).join("\n") : "No values."
      },
    }),

    odb_mapping_submit: tool({
      description:
        "Mapping work: submit the complete mapping (rules, unresolved, summary) for a design. Every rule is checked " +
        "against the board data; accepted rules are stored and used by all tools right away, replacing the previous " +
        "mapping. Returns what was accepted and why the rest was rejected.",
      args: { design: designArg, ...outputShape },
      async execute(args) {
        const { design, ...output } = args
        const v = await store.mapping.submitExternal(store.handle(design), output as MappingOutput)
        const text = formatValidation(v, 1, 1).replace(/\nDone\. Do not call any more tools\.$/, "")
        return v.rejected.length
          ? `${text}\nThe accepted rules are stored. Fix or drop the rejected ones and submit the complete output again (three submits at most).`
          : `${text}\nStored.`
      },
    }),

    // ---- part questions (the odb-part workflow, skills/odbplusplus/references/part-questions.md)

    odb_part_context: tool({
      description:
        "Part questions: one part on the board (pins and nets, other refdes with the same MPN), its datasheet status " +
        "and the saved notes: datasheet found earlier, links that did not work, earlier answers. Check the answers " +
        "before reading the datasheet again.",
      args: { refdes: refdesArg, design: designArg },
      async execute(args) {
        const r = await partRun(args.design, args.refdes)
        if ("error" in r) return r.error!
        const { board, c, status, run } = r
        const mpn = board.mpn(c)
        const same = mpn ? [...board.components.values()].filter((o) => o.refDes !== c.refDes && board.mpn(o) === mpn).map((o) => o.refDes) : []
        return [
          componentDetail(board, c, 6),
          "",
          same.length ? `Same MPN on this board: ${same.sort(naturalCompare).join(", ")}` : "No other part on this board has this MPN.",
          `Datasheet: ${status}`,
          "",
          "## Notes",
          notesSummary(run.notes),
        ].join("\n")
      },
    }),

    odb_part_datasheet: tool({
      description:
        "Part questions: read a part's datasheet. info: outline with page numbers; search: pages containing all words " +
        "of query; pages: text of pages from..to; section: one chapter by heading; set: register a datasheet PDF " +
        "found on the web (url), checked to contain the MPN and remembered for the part. Needs pdftotext.",
      args: {
        refdes: refdesArg,
        design: designArg,
        action: z.enum(["info", "search", "pages", "section", "set"]).describe("What to do"),
        query: z.string().optional().describe("search: words that must all be on the page"),
        from: z.number().int().optional().describe("pages: first page (1-based)"),
        to: z.number().int().optional().describe("pages: last page, at most 4 after from"),
        section: z.string().optional().describe("section: chapter heading, e.g. 'Absolute Maximum Ratings'"),
        url: z.string().optional().describe("set: direct link to the PDF"),
      },
      async execute(args) {
        const r = await partRun(args.design, args.refdes)
        if ("error" in r) return r.error!
        if (args.action === "set") return args.url ? part.setDatasheet(r.run, args.url) : "Pass url."
        const ds = r.run.datasheet
        if (!ds) return `No datasheet loaded (${r.status}). Find the PDF on the web and register it with action set, or answer from the board data.`
        switch (args.action) {
          case "info":
            return `${ds.url}, ${ds.pages.length} pages\n\n${outline(ds.pages)}`
          case "search":
            return args.query ? searchPages(ds.pages, args.query) : "Pass query."
          case "pages":
            if (!args.from) return "Pass from (and to)."
            return pageRange(ds.pages, args.from, Math.min(args.to ?? args.from, args.from + 4))
          case "section":
            if (!args.section) return "Pass section."
            return extractSection(ds.pages.join("\n"), args.section) ?? `No heading "${args.section}". Use info or search.`
        }
      },
    }),

    odb_part_answer: tool({
      description:
        "Part questions: save the answer to a question about a part in its notes, so later questions (on any board " +
        "with this MPN) find it with odb_part_context. Datasheet answers must cite pages of the loaded datasheet.",
      args: {
        refdes: refdesArg,
        design: designArg,
        question: z.string().describe("The question, self-contained"),
        answer: z.string().describe("The answer: concrete values with units and conditions, pin names, quotes where wording matters"),
        pages: z.array(z.number().int()).optional().describe("Datasheet pages the answer is on"),
        source: z.enum(["datasheet", "board", "web", "not-found"]).describe("Where the answer comes from"),
        confidence: z.enum(["high", "medium", "low"]),
      },
      async execute(args) {
        const r = await partRun(args.design, args.refdes, args.question)
        if ("error" in r) return r.error!
        const verdict = part.submitAnswer(r.run, args)
        if (!r.run.answer) return verdict
        r.keep()
        return `Saved in the notes for ${r.run.notes.mpn ?? r.c.refDes}.`
      },
    }),
  }
}
