# TerraFresh Administrator Provisioning Guide

## Overview

TerraFresh utilizes a non-destructive, terminal-based CLI for safely provisioning administrator accounts. This tool ensures that:
- Self-registration for admin accounts via the public web API remains strictly prohibited.
- Passwords are never passed via command-line arguments (preventing process table leaks and shell history storage).
- Passwords are typed interactively with terminal keystroke masking.
- Existing user accounts and collections are never overwritten or deleted.
- Standard bcrypt hashing (cost factor 10) and strict password complexity rules are enforced.

---

## Prerequisites

1. MongoDB connection URI configured in `backend/.env` (`MONGO_URI`).
2. Node.js LTS installed.

---

## Usage

### 1. Interactive Provisioning (Recommended)

From the `backend` directory, run:

```bash
npm run provision-admin
```

or directly:

```bash
node scripts/provisionAdmin.js
```

The CLI will prompt you for:
1. **Administrator Full Name**
2. **Administrator Email**
3. **Password** (hidden terminal input, minimum 10 characters with uppercase, lowercase, numbers, and special characters)
4. **Confirm Password**

### 2. Semi-Automated with Safe Flags

You may optionally pass the name and email via flags. The password will **always** be requested via secure interactive terminal input:

```bash
node scripts/provisionAdmin.js --name="<Admin Name>" --email="<admin@domain.com>"
```

> **Security Rule**: Any attempt to pass `--password`, `-password`, `-p`, or `--pass` via command-line arguments will be immediately rejected and terminate the script.

---

## Password Policy Requirements

The provisioning script enforces the following password complexity policy:
- **Minimum Length**: 10 characters (9 characters or fewer are strictly rejected).
- **Uppercase**: At least one uppercase letter (`A-Z`).
- **Lowercase**: At least one lowercase letter (`a-z`).
- **Digit**: At least one numeric digit (`0-9`).
- **Special Character**: At least one special symbol (`!@#$%^&*(),.?":{}|<>\-_`).
- **Credential Safety**: Passwords must never be passed via CLI arguments or environment variables and are never logged.

---

## Security Safeguards

- **No Overwrites**: If an account with the specified email already exists (whether admin, farmer, or consumer), provisioning is immediately aborted without modifying existing records.
- **No Data Reset**: The script never deletes or clears database collections.
- **No Credential Echoing**: Passwords and password hashes are never logged to console or stored in log files.
- **Port-Isolation**: Administrator provisioning is restricted to terminal CLI execution and is never exposed through web or HTTP endpoints.
