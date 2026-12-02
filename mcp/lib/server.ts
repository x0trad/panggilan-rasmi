import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { COUNTRIES, fetchImage, renderPanggilan, renderTakziah } from "./render.js";

const INSTRUCTIONS = `Tools for the PMO Visual Design Desk's internal graphics:
- panggilan_rasmi: official phone-call graphic (scene photo + caller inset + name/title card).
- takziah: condolence notice (Islam / Bukan Islam templates).
Image inputs must be http(s) URLs or data: URIs (base64). Names and titles accept "\\n" to force
where the second line breaks (max 2 lines each). Each call returns the PNG as an image — check it before publishing.`;

const img = (label: string) => z.string().describe(`${label}: http(s) URL or data: URI`);

function png(buf: Buffer, summary: string) {
  return {
    content: [
      { type: "text" as const, text: `${summary} (${Math.round(buf.length / 1024)} KB PNG)` },
      { type: "image" as const, data: buf.toString("base64"), mimeType: "image/png" },
    ],
  };
}

export function buildServer(): McpServer {
  const server = new McpServer({ name: "alat-dalaman", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "panggilan_rasmi",
    {
      title: "Panggilan Rasmi graphic",
      description:
        "Compose an official phone-call graphic: the scene photo fills the frame, the caller's photo sits as " +
        "an inset in one corner with a call card (green phone icon, name, title). A transparent PNG caller " +
        "cutout is trimmed to its visible pixels; an ordinary photo is used as a 4:3 crop.",
      inputSchema: {
        scene_image: img("Scene / desk photo (e.g. PM on the phone)"),
        caller_image: img("Photo of the person on the other end of the call"),
        name: z.string().describe('Caller name, e.g. "Shehbaz Sharif" or "Shehbaz\\nSharif"'),
        title: z.string().describe('Role line, e.g. "Perdana Menteri\\nPakistan"'),
        country: z.enum(Object.keys(COUNTRIES) as [string, ...string[]]).default("MY")
          .describe("ISO code; its emoji flag is the faint card watermark when no flag_image"),
        flag_image: img("Optional waving-flag photo for the card background").optional(),
        ratio: z.enum(["3:2", "4:5", "1:1", "9:16"]).default("3:2")
          .describe("3:2=1350x900, 4:5=1080x1350, 1:1=1080x1080, 9:16=1080x1920"),
        corner: z.enum(["tl", "tr", "bl", "br"]).default("tl"),
        inset_size: z.number().min(60).max(150).default(65),
        show_border: z.boolean().default(true),
        caller_zoom: z.number().min(100).max(300).default(100).describe("Percent; crops tighter"),
        caller_pan_x: z.number().min(-1).max(1).default(0).describe("-1 left edge .. 0 centre .. 1 right edge"),
        caller_pan_y: z.number().min(-1).max(1).default(0).describe("-1 top .. 1 bottom"),
        flag_zoom: z.number().min(100).max(300).default(100),
        flag_position: z.number().min(0).max(100).default(50),
        gradient_reach: z.number().min(15).max(100).default(55),
        gradient_opacity: z.number().min(0).max(100).default(93),
      },
    },
    async (a) => {
      const [scene, caller, flag] = await Promise.all([
        fetchImage(a.scene_image),
        fetchImage(a.caller_image),
        a.flag_image ? fetchImage(a.flag_image) : Promise.resolve(undefined),
      ]);
      const buf = await renderPanggilan({
        scene, caller, flag, name: a.name, title: a.title, country: a.country, ratio: a.ratio,
        corner: a.corner, insetSize: a.inset_size, showBorder: a.show_border, callerZoom: a.caller_zoom,
        callerPanX: a.caller_pan_x, callerPanY: a.caller_pan_y, flagZoom: a.flag_zoom,
        flagPosition: a.flag_position, gradientReach: a.gradient_reach, gradientOpacity: a.gradient_opacity,
      });
      return png(buf, `Panggilan Rasmi ${a.ratio} — ${a.name.replace(/\n/g, " ")}`);
    },
  );

  server.registerTool(
    "takziah",
    {
      title: "Takziah notice",
      description:
        "Compose a 1012x1350 Takziah (condolence) notice. template 'muslim' = 'kembali ke Rahmatullah' with " +
        "Masihi + Hijri dates; 'nonmuslim' = 'Meninggal dunia pada <date>'. Optional portrait is rendered " +
        "grayscale with feathered edges.",
      inputSchema: {
        name: z.string().describe('Deceased\'s name, "\\n" forces the line break'),
        title: z.string().describe('Honorific / description, e.g. "\\"Bapa MRSM\\"\\nPengasas MRSM"'),
        template: z.enum(["muslim", "nonmuslim"]).default("muslim"),
        date_gregorian: z.string().default("").describe('Muslim template, e.g. "25 Ogos 2026"'),
        date_hijri: z.string().default("").describe('Muslim template, e.g. "12 Rabiulawal 1448H"'),
        date: z.string().default("").describe('Non-Muslim template, e.g. "23 Jun 2026"'),
        photo_image: img("Optional portrait").optional(),
        photo_zoom: z.number().min(1).max(3).default(1),
        photo_pan_x: z.number().min(-1).max(1).default(0),
        photo_pan_y: z.number().min(-1).max(1).default(0),
        photo_size: z.number().min(150).max(380).default(250),
        photo_contrast: z.number().min(-100).max(100).default(0),
      },
    },
    async (a) => {
      if (a.template === "muslim" && !(a.date_gregorian && a.date_hijri)) {
        return { isError: true, content: [{ type: "text" as const, text: "Muslim template needs both date_gregorian and date_hijri." }] };
      }
      if (a.template === "nonmuslim" && !a.date) {
        return { isError: true, content: [{ type: "text" as const, text: "Non-Muslim template needs `date`." }] };
      }
      const photo = a.photo_image ? await fetchImage(a.photo_image) : undefined;
      const buf = await renderTakziah({
        template: a.template, name: a.name, title: a.title, dateGregorian: a.date_gregorian,
        dateHijri: a.date_hijri, date: a.date, photo, photoZoom: a.photo_zoom, photoPanX: a.photo_pan_x,
        photoPanY: a.photo_pan_y, photoSize: a.photo_size, photoContrast: a.photo_contrast,
      });
      return png(buf, `Takziah (${a.template}) — ${a.name.replace(/\n/g, " ")}`);
    },
  );

  server.registerTool(
    "list_countries",
    { title: "List countries", description: "Country codes accepted by panggilan_rasmi's `country`.", inputSchema: {} },
    async () => ({ content: [{ type: "text" as const, text: JSON.stringify(COUNTRIES, null, 2) }] }),
  );

  return server;
}
