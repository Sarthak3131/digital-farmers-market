#!/usr/bin/env node
/**
 * Safe Administrative User Provisioning CLI for TerraFresh
 * 
 * Securely provisions a new administrator account without destructive resets.
 * Passwords must be entered interactively via hidden terminal input.
 * Command-line password arguments are strictly rejected for security.
 */

import readline from "node:readline";
import process from "node:process";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import User from "../models/User.js";

dotenv.config();

/**
 * Validates email format.
 * @param {string} email
 * @returns {boolean}
 */
export function validateEmail(email) {
  if (typeof email !== "string") return false;
  const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return re.test(email.trim());
}

/**
 * Validates password strength against production security standards.
 * Requirements: Minimum 10 characters, at least 1 uppercase, 1 lowercase, 1 digit, 1 special character.
 * @param {string} password
 * @returns {{ valid: boolean, message?: string }}
 */
export function validatePasswordStrength(password) {
  if (!password || typeof password !== "string") {
    return { valid: false, message: "Password is required and must be a valid string." };
  }
  if (password.length < 10) {
    return { valid: false, message: "Password must be at least 10 characters long." };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, message: "Password must contain at least one uppercase letter (A-Z)." };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, message: "Password must contain at least one lowercase letter (a-z)." };
  }
  if (!/[0-9]/.test(password)) {
    return { valid: false, message: "Password must contain at least one number (0-9)." };
  }
  if (!/[!@#$%^&*(),.?":{}|<>\-_]/.test(password)) {
    return { valid: false, message: "Password must contain at least one special character (!@#$%^&* etc.)." };
  }
  return { valid: true };
}

/**
 * Prompts user for visible text input.
 * @param {string} promptText
 * @returns {Promise<string>}
 */
export function promptVisible(promptText) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(promptText, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

/**
 * Prompts user for hidden/masked password input.
 * Supports interactive TTY masking as well as non-TTY piped inputs for testing.
 * @param {string} promptText
 * @returns {Promise<string>}
 */
export function promptHiddenPassword(promptText = "Enter password: ") {
  return new Promise((resolve) => {
    if (!process.stdin.isTTY) {
      // Non-interactive / piped stream
      const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
        terminal: false,
      });
      process.stdout.write(promptText);
      rl.question("", (answer) => {
        rl.close();
        resolve((answer || "").trim());
      });
      return;
    }

    // Interactive TTY mode: mask keystrokes with '*'
    process.stdout.write(promptText);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");

    let password = "";

    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n" || char === "\u0004") {
          stdin.setRawMode(wasRaw || false);
          stdin.pause();
          stdin.removeListener("data", onData);
          process.stdout.write("\n");
          resolve(password);
          return;
        } else if (char === "\u0003") {
          // Ctrl+C
          stdin.setRawMode(wasRaw || false);
          stdin.pause();
          stdin.removeListener("data", onData);
          process.stdout.write("\nOperation aborted by user.\n");
          process.exit(1);
        } else if (char === "\b" || char === "\x7f") {
          // Backspace
          if (password.length > 0) {
            password = password.slice(0, -1);
            process.stdout.write("\b \b");
          }
        } else if (char.charCodeAt(0) >= 32) {
          password += char;
          process.stdout.write("*");
        }
      }
    };

    stdin.on("data", onData);
  });
}

/**
 * Programmatic administrator provisioning function.
 * Validates credentials, checks for existing user conflicts, and securely provisions an admin.
 * 
 * @param {Object} params
 * @param {string} params.name
 * @param {string} params.email
 * @param {string} params.password
 * @param {string} [params.mongoUri]
 * @returns {Promise<{ success: boolean, user: Object }>}
 */
export async function provisionAdmin({ name, email, password, mongoUri }) {
  if (!name || typeof name !== "string" || !name.trim()) {
    throw new Error("Admin name is required.");
  }

  const cleanEmail = (email || "").toLowerCase().trim();
  if (!validateEmail(cleanEmail)) {
    throw new Error("Invalid email address format.");
  }

  const strength = validatePasswordStrength(password);
  if (!strength.valid) {
    throw new Error(strength.message);
  }

  const uri = mongoUri || process.env.MONGO_URI || "mongodb://127.0.0.1:27017/digital-farmers-market";
  const shouldDisconnect = mongoose.connection.readyState === 0;

  if (shouldDisconnect) {
    await mongoose.connect(uri);
  }

  try {
    const existingUser = await User.findOne({ email: cleanEmail });
    if (existingUser) {
      throw new Error(`An account with email "${cleanEmail}" already exists (role: ${existingUser.role}). Refusing to overwrite existing user or credentials.`);
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const adminUser = await User.create({
      name: name.trim(),
      email: cleanEmail,
      password: hashedPassword,
      role: "admin",
      isActive: true,
      isVerified: true,
    });

    return {
      success: true,
      user: {
        _id: adminUser._id,
        name: adminUser.name,
        email: adminUser.email,
        role: adminUser.role,
        isActive: adminUser.isActive,
        createdAt: adminUser.createdAt,
      },
    };
  } finally {
    if (shouldDisconnect) {
      await mongoose.disconnect();
    }
  }
}

/**
 * Interactive CLI runner.
 */
async function runCLI() {
  console.log("=================================================");
  console.log(" TerraFresh — Safe Administrator Provisioning CLI");
  console.log("=================================================");

  // Enforce command-line argument security: Reject any password flags
  for (const arg of process.argv.slice(2)) {
    if (/^--?password/i.test(arg) || /^-p(=|$)/i.test(arg) || /^--?pass(=|$)/i.test(arg)) {
      console.error("\n❌ Security Violation: Passwords cannot be passed via command-line arguments.");
      console.error("   Passwords must be entered interactively via hidden terminal prompt.\n");
      process.exit(1);
    }
  }

  // Parse optional name/email arguments if provided
  let argName = "";
  let argEmail = "";
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--name=")) {
      argName = arg.split("=")[1].replace(/^["']|["']$/g, "").trim();
    } else if (arg.startsWith("--email=")) {
      argEmail = arg.split("=")[1].replace(/^["']|["']$/g, "").trim();
    }
  }

  const name = argName || await promptVisible("Enter administrator full name: ");
  if (!name.trim()) {
    console.error("❌ Error: Administrator name cannot be empty.");
    process.exit(1);
  }

  const email = argEmail || await promptVisible("Enter administrator email: ");
  if (!validateEmail(email)) {
    console.error("❌ Error: Invalid email format.");
    process.exit(1);
  }

  console.log("Enter a strong password (minimum 10 characters, with uppercase, lowercase, numbers, and symbols).");
  const password = await promptHiddenPassword("Enter admin password: ");
  const passwordConfirm = await promptHiddenPassword("Confirm admin password: ");

  if (password !== passwordConfirm) {
    console.error("\n❌ Error: Passwords do not match. Aborting.\n");
    process.exit(1);
  }

  const strength = validatePasswordStrength(password);
  if (!strength.valid) {
    console.error(`\n❌ Error: ${strength.message}\n`);
    process.exit(1);
  }

  try {
    console.log(`\nConnecting to database and provisioning admin: ${email}...`);
    const result = await provisionAdmin({ name, email, password });
    console.log("✅ Administrator successfully provisioned!");
    console.log(`   ID:    ${result.user._id}`);
    console.log(`   Name:  ${result.user.name}`);
    console.log(`   Email: ${result.user.email}`);
    console.log(`   Role:  ${result.user.role}`);
    console.log("Ready to log into the TerraFresh Admin portal.\n");
    process.exit(0);
  } catch (err) {
    console.error(`\n❌ Provisioning failed: ${err.message}\n`);
    process.exit(1);
  }
}

// Execute CLI only when run directly from command line
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runCLI().catch((err) => {
    console.error("Unexpected CLI Error:", err);
    process.exit(1);
  });
}
