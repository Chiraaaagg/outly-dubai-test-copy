"use server";

import "@/server/wiring";
import { z } from "zod";
import { parseWith } from "@/server/lib/http";
import { authService } from "@/server/services/auth.service";
import { NOTE_MAX, type TeamNote } from "@/server/staffdesk/after-sale-contracts";
import { deskActorFrom } from "@/server/staffdesk/desk-actor";
import { deskNotesService } from "@/server/staffdesk/desk-notes.service";
import { runAction, type ActionResult } from "./result";

/** Notes for the team on a booking file (doc 34 §3.2). The service checks who may open the file and writes the audit row. */

const noteSchema = z.strictObject({
  fileId: z.uuid("This page is out of date. Reload it."),
  text: z.string().trim().min(1, "Write something first").max(NOTE_MAX, `Keep the note to ${NOTE_MAX} characters`),
});

export async function addTeamNote(input: z.input<typeof noteSchema>): Promise<ActionResult<TeamNote>> {
  return runAction(async () => {
    const actor = deskActorFrom(await authService.requireCookies("desk.use"));
    const { fileId, text } = parseWith(noteSchema, input);
    return deskNotesService.add(actor, fileId, text);
  });
}
