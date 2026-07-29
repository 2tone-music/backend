import type { SettingsRepository } from "./repository";
import type { UserSettings } from "./types";

export class SettingsService {
  constructor(private readonly repository: SettingsRepository) {}

  getByUser(userId: number) {
    return this.repository.getByUser(userId);
  }

  updateByUser(userId: number, input: Partial<UserSettings>) {
    return this.repository.updateByUser(userId, input);
  }
}
