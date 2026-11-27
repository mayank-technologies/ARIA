/**
 * ARIA Persistent Reminders, Calendar Events & Morning Briefing Manager
 *
 * Persists reminders with recurrence (one_time, daily, weekly, custom) and real
 * user-created calendar events without fabricating synthetic schedule items.
 */

import fs from "node:fs";
import path from "node:path";

export type ReminderRecurrence = "one_time" | "daily" | "weekly" | "custom";

export interface ReminderRecord {
  id: string;
  text: string;
  time?: string; // "HH:MM"
  date?: string; // "YYYY-MM-DD"
  recurrence: ReminderRecurrence;
  customDays?: number[]; // 0 (Sun) - 6 (Sat)
  customIntervalMinutes?: number;
  completed: boolean;
  lastTriggeredAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface CalendarEventRecord {
  id: string;
  title: string;
  date: string; // "YYYY-MM-DD"
  time: string; // "HH:MM"
  description?: string;
  completed: boolean;
  createdAt: number;
}

function getDataDir(): string {
  const dir = process.env.ARIA_USER_DATA_DIR || process.cwd();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getRemindersFile(): string {
  return path.join(getDataDir(), "reminders.json");
}

function getCalendarFile(): string {
  return path.join(getDataDir(), "calendar-events.json");
}

export function listReminders(): ReminderRecord[] {
  try {
    const file = getRemindersFile();
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify([], null, 2), "utf8");
      return [];
    }
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error("[ReminderManager] Error reading reminders:", err);
    return [];
  }
}

function writeReminders(items: ReminderRecord[]): void {
  fs.writeFileSync(getRemindersFile(), JSON.stringify(items, null, 2), "utf8");
}

export function createReminder(input: {
  text: string;
  time?: string;
  date?: string;
  recurrence?: ReminderRecurrence;
  customDays?: number[];
  customIntervalMinutes?: number;
}): ReminderRecord {
  const text = String(input.text || "").trim();
  if (!text) throw new Error("Reminder text is required.");

  const recurrence: ReminderRecurrence =
    input.recurrence && ["one_time", "daily", "weekly", "custom"].includes(input.recurrence)
      ? input.recurrence
      : "one_time";

  const now = Date.now();
  const record: ReminderRecord = {
    id: "rem-" + Math.random().toString(36).substring(2, 10),
    text,
    time: input.time?.trim() || undefined,
    date: input.date?.trim() || undefined,
    recurrence,
    customDays: Array.isArray(input.customDays) ? input.customDays : undefined,
    customIntervalMinutes:
      typeof input.customIntervalMinutes === "number" && input.customIntervalMinutes > 0
        ? Math.round(input.customIntervalMinutes)
        : undefined,
    completed: false,
    createdAt: now,
    updatedAt: now,
  };

  const items = listReminders();
  items.unshift(record);
  writeReminders(items);
  return record;
}

export function updateReminder(
  id: string,
  updates: Partial<
    Pick<
      ReminderRecord,
      "text" | "time" | "date" | "recurrence" | "customDays" | "customIntervalMinutes" | "completed"
    >
  >
): ReminderRecord | null {
  const items = listReminders();
  const idx = items.findIndex((r) => r.id === id);
  if (idx === -1) return null;

  items[idx] = {
    ...items[idx],
    ...updates,
    updatedAt: Date.now(),
  };
  writeReminders(items);
  return items[idx];
}

export function deleteReminder(id: string): boolean {
  const items = listReminders();
  const filtered = items.filter((r) => r.id !== id);
  if (filtered.length === items.length) return false;
  writeReminders(filtered);
  return true;
}

/**
 * Evaluates due reminders at current time and prevents duplicate firing in same minute.
 */
export function checkDueReminders(now: Date = new Date()): ReminderRecord[] {
  const items = listReminders();
  const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const todayStr = now.toISOString().split("T")[0];
  const dayOfWeek = now.getDay();
  const nowMs = now.getTime();
  const due: ReminderRecord[] = [];
  let changed = false;

  for (const r of items) {
    if (r.completed) continue;
    // Prevent re-firing within 65 seconds
    if (r.lastTriggeredAt && nowMs - r.lastTriggeredAt < 65000) continue;

    let shouldFire = false;
    if (r.recurrence === "custom" && r.customIntervalMinutes && r.customIntervalMinutes > 0) {
      const anchor = r.lastTriggeredAt || r.createdAt;
      if (nowMs - anchor >= r.customIntervalMinutes * 60_000) {
        shouldFire = true;
      }
    } else if (r.time && r.time === hhmm) {
      if (r.recurrence === "daily") {
        shouldFire = true;
      } else if (r.recurrence === "weekly") {
        const createdDay = r.date ? new Date(r.date).getDay() : new Date(r.createdAt).getDay();
        const targetDays = r.customDays?.length ? r.customDays : [createdDay];
        shouldFire = targetDays.includes(dayOfWeek);
      } else if (r.recurrence === "custom" && r.customDays?.length) {
        shouldFire = r.customDays.includes(dayOfWeek);
      } else {
        // one_time
        shouldFire = !r.date || r.date === todayStr;
      }
    }

    if (shouldFire) {
      r.lastTriggeredAt = nowMs;
      if (r.recurrence === "one_time") {
        r.completed = true;
      }
      r.updatedAt = nowMs;
      due.push({ ...r });
      changed = true;
    }
  }

  if (changed) {
    writeReminders(items);
  }
  return due;
}

export function listCalendarEvents(): CalendarEventRecord[] {
  try {
    const file = getCalendarFile();
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify([], null, 2), "utf8");
      return [];
    }
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function createCalendarEvent(input: {
  title: string;
  date: string;
  time: string;
  description?: string;
}): CalendarEventRecord {
  const title = String(input.title || "").trim();
  if (!title) throw new Error("Event title is required.");
  const items = listCalendarEvents();
  const evt: CalendarEventRecord = {
    id: "cal-" + Math.random().toString(36).substring(2, 10),
    title,
    date: input.date || new Date().toISOString().split("T")[0],
    time: input.time || "09:00",
    description: input.description?.trim() || undefined,
    completed: false,
    createdAt: Date.now(),
  };
  items.push(evt);
  fs.writeFileSync(getCalendarFile(), JSON.stringify(items, null, 2), "utf8");
  return evt;
}

export function deleteCalendarEvent(id: string): boolean {
  const items = listCalendarEvents();
  const filtered = items.filter((e) => e.id !== id);
  if (filtered.length === items.length) return false;
  fs.writeFileSync(getCalendarFile(), JSON.stringify(filtered, null, 2), "utf8");
  return true;
}

export function toggleCalendarEvent(id: string): CalendarEventRecord | null {
  const items = listCalendarEvents();
  const idx = items.findIndex((e) => e.id === id);
  if (idx === -1) return null;
  items[idx].completed = !items[idx].completed;
  fs.writeFileSync(getCalendarFile(), JSON.stringify(items, null, 2), "utf8");
  return items[idx];
}

export interface MorningBriefingData {
  generatedAt: string;
  greeting: string;
  dateLabel: string;
  weather: any;
  remindersToday: ReminderRecord[];
  activeTasks: ReminderRecord[];
  calendarEventsToday: CalendarEventRecord[];
  upcomingCalendarEvents: CalendarEventRecord[];
  priorities: string[];
  spokenSummary: string;
}

export async function generateMorningBriefing(params: {
  userName?: string;
  location?: string;
  priorities?: string[];
  weatherFetcher: (location?: string) => Promise<any>;
}): Promise<MorningBriefingData> {
  const now = new Date();
  const hour = now.getHours();
  const greetingPrefix =
    hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const userName = params.userName?.trim() || "there";
  const greeting = `${greetingPrefix}, ${userName}!`;
  const todayStr = now.toISOString().split("T")[0];
  const dateLabel = now.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  const weather = await params.weatherFetcher(params.location || "New Delhi");

  const allReminders = listReminders().filter((r) => !r.completed);
  const remindersToday = allReminders.filter(
    (r) =>
      r.recurrence === "daily" ||
      !r.date ||
      r.date === todayStr ||
      (r.recurrence === "weekly" &&
        (r.customDays?.length ? r.customDays.includes(now.getDay()) : true))
  );

  const allEvents = listCalendarEvents().filter((e) => !e.completed);
  const calendarEventsToday = allEvents.filter((e) => e.date === todayStr);
  const upcomingCalendarEvents = allEvents
    .filter((e) => e.date > todayStr)
    .slice(0, 5);

  const priorities = Array.isArray(params.priorities)
    ? params.priorities.filter(Boolean)
    : [];

  const weatherPhrase =
    weather && weather.temperature_celsius
      ? `In ${weather.location || "your area"}, it is currently ${weather.temperature_celsius} and ${weather.condition || "clear"}.`
      : "Live weather data is currently unavailable.";

  const remPhrase =
    remindersToday.length > 0
      ? `You have ${remindersToday.length} active reminder${remindersToday.length > 1 ? "s" : ""}: ${remindersToday
          .slice(0, 3)
          .map((r) => (r.time ? `${r.text} at ${r.time}` : r.text))
          .join(", ")}.`
      : "You have no pending reminders scheduled for today.";

  const calPhrase =
    calendarEventsToday.length > 0
      ? `You have ${calendarEventsToday.length} calendar event${calendarEventsToday.length > 1 ? "s" : ""} today: ${calendarEventsToday
          .slice(0, 3)
          .map((e) => `${e.title} at ${e.time}`)
          .join(", ")}.`
      : "Your calendar is clear for today.";

  const priorityPhrase =
    priorities.length > 0
      ? `Your top priorities: ${priorities.slice(0, 3).join(", ")}.`
      : "";

  const spokenSummary = [greeting, `Today is ${dateLabel}.`, weatherPhrase, remPhrase, calPhrase, priorityPhrase]
    .filter(Boolean)
    .join(" ");

  return {
    generatedAt: now.toISOString(),
    greeting,
    dateLabel,
    weather,
    remindersToday,
    activeTasks: allReminders,
    calendarEventsToday,
    upcomingCalendarEvents,
    priorities,
    spokenSummary,
  };
}
