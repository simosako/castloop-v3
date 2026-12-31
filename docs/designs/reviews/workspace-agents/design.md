# Workspace guide design review

Reviewed the proposed guide against the four published skill entry points on 2026-12-31. The workflow boundaries match. Use `podaerie-setup` for deployment and updates, `podaerie-onboarding` for a first Show and Episode, `podaerie-migrate` for RSS and host transfer, and `podaerie` for ongoing management and recovery.

The skills use Show listing for discovery in a configured workspace. Qualify that example because local init alone provides no deployment. Keep approval guidance as a minimum and defer additional workflow checks to the skills. Treat installation as an administrator choice.

Exclusive creation protects administrator edits and dangling links. Keeping the write outside shared initialization protects implicit imports. A fixed stderr warning preserves structured output and avoids disclosing filesystem details. No blocking findings.
