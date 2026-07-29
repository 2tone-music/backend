import type { UserSettings } from "./types";

export interface SettingsRepository {
  getByUser(userId: number): Promise<UserSettings>;
  updateByUser(userId: number, input: Partial<UserSettings>): Promise<UserSettings>;
}
