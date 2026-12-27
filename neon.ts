import { defineConfig } from '@neon/config/v1';

export default defineConfig({
  // Sends the codes that reset a password or confirm an email address. The accounts themselves are ours.
  auth: true,
  // Settings per branch
  branch: branch => {
    if (branch.isDefault) {
      // The main branch uses the project defaults.
      return {};
    }
    if (!branch.exists) {
      // New branches delete themselves after a while.
      // Run `neon checkout <name>` to create a branch with these settings.
      return { ttl: '7d' };
    }
    // An existing branch stays as it is.
    return {};
  },
});
