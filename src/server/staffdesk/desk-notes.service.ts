import "server-only";
import type { DeskNotesService, TeamNote } from "./after-sale-contracts";

/** Placeholder of the lead: package B writes this file. */
export async function notesOf(_fileId: string): Promise<TeamNote[]> {
  return [];
}
export const deskNotesService: DeskNotesService = {
  async list() {
    return [];
  },
  async add() {
    throw new Error("not built yet");
  },
};
