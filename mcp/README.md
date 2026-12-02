# Alat Dalaman MCP (Vercel)

Remote MCP server for the Panggilan Rasmi and Takziah tools, so agents can generate the graphics without opening the web page.

It loads the live tools from `https://panggilan-rasmi.vercel.app` (the `index.html` / `takziah.html` in this repo) in serverless Chromium, fills in the inputs and returns the canvas as a PNG. Updates to the web tool reach the MCP automatically.

## Endpoint

```
https://<project>.vercel.app/mcp
Authorization: Bearer <MCP_TOKEN>        (or ?token=<MCP_TOKEN> for clients without headers)
```

Transport: Streamable HTTP, stateless, JSON responses.

## Tools

- `panggilan_rasmi`: scene_image, caller_image, name, title, country, flag_image?, ratio, corner, inset_size, show_border, caller_zoom, caller_pan_x/y, flag_*, gradient_*
- `takziah`: name, title, template (muslim|nonmuslim), date_gregorian + date_hijri | date, photo_image?, photo_*
- `list_countries`

Images must be **http(s) URLs or data: URIs**. Use `\n` in name/title to force the line break.

## Deploy

Import this repo in Vercel with **Root Directory = `mcp`**, framework "Other", then add an env var `MCP_TOKEN` (Sensitive). Without `MCP_TOKEN` every request is rejected.

Env vars (optional): `WEB_BASE_URL` (default `https://panggilan-rasmi.vercel.app`).

## Notes

- If the HTML tool is restructured so the line `renderFinal();` + `if(document.fonts && document.fonts.ready){` at the end of the script changes, the server returns a "hook anchor not found" error instead of rendering wrongly. Update `ANCHOR` in `lib/render.ts`.
- Serverless Chromium has no Helvetica, so the call card uses the Inter fallback already listed in the tool's font stack.
