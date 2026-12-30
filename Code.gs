/**
 * ============================================================================
 * TECHNOVIZA 2K27 — Google Apps Script Backend (Code.gs)
 * Cashfree Web Checkout (v3, Sandbox Mode) + Bound Google Sheet + 50/day Limit
 * Shree Venkateshwara Hi-Tech Engineering College — Department of AIML
 *
 * SECURITY:
 * Store your Cashfree credentials ONLY in Apps Script Script Properties:
 *   Project Settings -> Script Properties:
 *     CASHFREE_APP_ID     = your_sandbox_app_id
 *     CASHFREE_SECRET_KEY = your_sandbox_secret_key
 *
 * Never put CASHFREE_SECRET_KEY in HTML, CSS, JS, or GitHub!
 * ============================================================================
 */

// Maximum participants (leader + team members) allowed per day (IST)
const DAILY_LIMIT = 50;
// Minutes to hold seats while a student completes payment
const HOLD_MINUTES = 15;

const CONFIG = {
  PENDING_SHEET_NAME: 'PendingOrders',
  VERIFIED_SHEET_NAME: 'Registrations',

  EVENT_TITLE: 'TECHNOVIZA 2K27',
  FEE_PER_PERSON: 300, // INR per person
  DAILY_LIMIT: DAILY_LIMIT,
  HOLD_MS: HOLD_MINUTES * 60 * 1000,

  // Cashfree Sandbox API (switch to https://api.cashfree.com/pg for production)
  CASHFREE_API_BASE: 'https://sandbox.cashfree.com/pg',
  CASHFREE_API_VERSION: '2023-08-01',

  // Return URL after Cashfree checkout completes
  RETURN_URL: 'https://preethamrajr05-cyber.github.io/technoviza/payment.html?order_id={order_id}',

  // Hard server-side registration deadline (IST = UTC+05:30)
  DEADLINE_ISO: '2027-01-27T23:59:59+05:30',
  TIMEZONE: 'Asia/Kolkata',

  // Additional team members besides leader (4 => max 5 people total)
  MAX_TEAM_MEMBERS: 4,

  ALLOWED_EVENTS: [
    'Paper Presentation',
    'Project Presentation',
    'Web Design',
    'Technical Quiz',
  ],
  ALLOWED_YEARS: [
    '1st Year',
    '2nd Year',
    '3rd Year',
    '4th Year',
    'PG / Other',
  ],
};

const PENDING_HEADERS = [
  'Order ID',
  'Created At (IST)',
  'Registration ID',
  'Name',
  'College',
  'Department',
  'Year',
  'Email',
  'Phone',
  'Events',
  'Team Members',
  'Participant Count',
  'Total Amount',
  'Status',
  'Payment ID',
  'Last Checked (IST)',
  'Date Key (IST)',
  'Hold Expires At (ms)',
];

const VERIFIED_HEADERS = [
  'Date and Time',
  'Registration ID',
  'Name',
  'College',
  'Department',
  'Year',
  'Email',
  'Phone',
  'Events',
  'Team Members',
  'Total Amount',
  'Order ID',
  'Payment ID',
  'Payment Status',
];

/**
 * Run this ONCE from the Apps Script editor to create both sheet tabs & verify
 * that CASHFREE_APP_ID and CASHFREE_SECRET_KEY exist in Script Properties.
 */
function setup() {
  const pendingSheet = getOrCreateSheet_(CONFIG.PENDING_SHEET_NAME, PENDING_HEADERS);
  const verifiedSheet = getOrCreateSheet_(CONFIG.VERIFIED_SHEET_NAME, VERIFIED_HEADERS);
  const creds = getCashfreeCreds_();
  Logger.log('Setup complete!');
  Logger.log('Pending tab ready: ' + pendingSheet.getName());
  Logger.log('Verified tab ready: ' + verifiedSheet.getName());
  Logger.log('Daily limit (IST): ' + DAILY_LIMIT + ' participants/day');
  Logger.log('Seat hold duration: ' + HOLD_MINUTES + ' minutes');
  Logger.log('Cashfree App ID loaded: ' + creds.appId.slice(0, 8) + '...');
  Logger.log('Return URL: ' + CONFIG.RETURN_URL);
  Logger.log('Deadline (IST): ' + formatIST_(new Date(CONFIG.DEADLINE_ISO)));
}

/**
 * Health check & live status endpoint (deadline + seats left today in IST).
 */
function doGet() {
  const now = new Date();
  const deadline = new Date(CONFIG.DEADLINE_ISO);
  const registrationOpen = now.getTime() <= deadline.getTime();
  const seatInfo = getTodaySeatStatus_(now);

  return jsonResponse_({
    ok: true,
    event: CONFIG.EVENT_TITLE,
    registrationOpen: registrationOpen,
    deadlineIST: '27/01/2027 11:59 PM IST',
    serverTimeMs: now.getTime(),
    serverTimeIST: formatIST_(now),
    feePerPerson: CONFIG.FEE_PER_PERSON,
    dailyLimit: DAILY_LIMIT,
    seatsUsedToday: seatInfo.used,
    seatsLeftToday: seatInfo.left,
    dailyFull: seatInfo.left <= 0,
    holdMinutes: HOLD_MINUTES,
  });
}

/**
 * Main POST router:
 * - action: 'createOrder'   -> locks, checks daily seat limit, creates Cashfree order, holds seats 15 min
 * - action: 'verifyPayment' -> confirms Cashfree order is PAID with matching amount, saves "Verified" (or "Over limit")
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, message: 'Empty request payload.' });
    }

    let data;
    try {
      data = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse_({ ok: false, message: 'Invalid JSON request.' });
    }

    const action = String(data.action || '').trim();
    if (action === 'createOrder') {
      return handleCreateOrder_(data);
    }
    if (action === 'verifyPayment') {
      return handleVerifyPayment_(data);
    }

    return jsonResponse_({ ok: false, message: 'Unknown action: ' + action });
  } catch (err) {
    Logger.log('doPost error: ' + err);
    return jsonResponse_({
      ok: false,
      message: 'Server error while processing payment. Please try again or contact the coordinators.',
    });
  }
}

/* ============================================================================
   1. Check Daily Limit (LockService) -> Create Cashfree Order -> Hold 15 min
   ============================================================================ */
function handleCreateOrder_(data) {
  const now = new Date();
  if (now.getTime() > new Date(CONFIG.DEADLINE_ISO).getTime()) {
    return jsonResponse_({
      ok: false,
      closed: true,
      message: 'Registration closed on 27/01/2027 at 11:59 PM IST.',
    });
  }

  const validated = validatePayload_(data);
  if (!validated.ok) {
    return jsonResponse_({ ok: false, message: validated.message });
  }

  const entry = validated.entry;
  const creds = getCashfreeCreds_();
  const registrationId = generateRegistrationId_(now);
  const orderId = 'TV27_' + Date.now() + '_' + Math.floor(Math.random() * 900 + 100);
  const participantCount = 1 + entry.teamMembers.length;
  const totalAmount = participantCount * CONFIG.FEE_PER_PERSON;
  const todayKey = getISTDateKey_(now);

  // Acquire lock BEFORE checking seat limit & creating Cashfree order
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) {
    return jsonResponse_({
      ok: false,
      message: 'Server is busy right now. Please wait a few seconds and try again.',
    });
  }

  try {
    const seatInfo = getTodaySeatStatus_(now);
    if (seatInfo.left <= 0) {
      return jsonResponse_({
        ok: false,
        dailyFull: true,
        seatsLeftToday: 0,
        dailyLimit: DAILY_LIMIT,
        message: "Today's registrations are full, try again tomorrow.",
      });
    }

    if (participantCount > seatInfo.left) {
      return jsonResponse_({
        ok: false,
        dailyFull: false,
        seatsLeftToday: seatInfo.left,
        dailyLimit: DAILY_LIMIT,
        message: 'Only ' + seatInfo.left + ' seat(s) left today, but your team has ' + participantCount + ' participant(s). Please reduce team size or try again tomorrow.',
      });
    }

    // Create Cashfree PG Order (amount in INR rupees)
    const customerId = 'CUST_' + entry.phone + '_' + Math.floor(Math.random() * 900 + 100);
    const orderPayload = {
      order_id: orderId,
      order_amount: totalAmount,
      order_currency: 'INR',
      customer_details: {
        customer_id: customerId,
        customer_name: entry.leaderName,
        customer_email: entry.email,
        customer_phone: entry.phone,
      },
      order_meta: {
        return_url: CONFIG.RETURN_URL,
      },
      order_note: CONFIG.EVENT_TITLE + ' - ' + participantCount + ' participant(s)',
    };

    const order = cashfreeRequest_('POST', '/orders', creds, orderPayload);
    if (!order || !order.payment_session_id || !order.order_id) {
      Logger.log('Cashfree order creation failed: ' + JSON.stringify(order));
      return jsonResponse_({
        ok: false,
        message: (order && order.message) ? order.message : 'Could not create Cashfree payment order. Please try again.',
      });
    }

    // Save as "Unpaid" with a 15-minute hold
    const holdExpiresMs = now.getTime() + CONFIG.HOLD_MS;
    const pendingSheet = getOrCreateSheet_(CONFIG.PENDING_SHEET_NAME, PENDING_HEADERS);
    pendingSheet.appendRow([
      order.order_id,
      formatIST_(now),
      registrationId,
      sanitizeCell_(entry.leaderName),
      sanitizeCell_(entry.college),
      sanitizeCell_(entry.department),
      sanitizeCell_(entry.year),
      sanitizeCell_(entry.email),
      "'" + entry.phone,
      sanitizeCell_(entry.events.join(', ')),
      sanitizeCell_(entry.teamMembers.length ? entry.teamMembers.join(', ') : 'None (Solo)'),
      participantCount,
      totalAmount,
      'Unpaid',
      '',
      formatIST_(now),
      todayKey,
      holdExpiresMs,
    ]);

    return jsonResponse_({
      ok: true,
      orderId: order.order_id,
      paymentSessionId: order.payment_session_id,
      totalAmount: totalAmount,
      participantCount: participantCount,
      registrationId: registrationId,
      holdExpiresMs: holdExpiresMs,
      seatsLeftToday: Math.max(0, seatInfo.left - participantCount),
      dailyLimit: DAILY_LIMIT,
    });
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
   2. Verify Order Status Directly with Cashfree API (must be PAID + exact amt)
   ============================================================================ */
function handleVerifyPayment_(data) {
  const orderId = String(data.order_id || data.orderId || '').trim();
  if (!orderId) {
    return jsonResponse_({ ok: false, message: 'Missing order_id for payment verification.' });
  }

  const creds = getCashfreeCreds_();
  const order = cashfreeRequest_('GET', '/orders/' + encodeURIComponent(orderId), creds, null);

  if (!order || order.code === 'order_not_found') {
    return jsonResponse_({ ok: false, message: 'Could not find this order in Cashfree.' });
  }

  if (order.order_status !== 'PAID') {
    return jsonResponse_({
      ok: false,
      orderStatus: order.order_status || 'UNKNOWN',
      message: 'Payment is not completed yet (status: ' + (order.order_status || 'PENDING') + '). If money was deducted, it will be rechecked automatically.',
    });
  }

  // Optional: grab payment ID from /orders/{order_id}/payments
  let paymentId = String(order.cf_order_id || '');
  const payments = cashfreeRequest_('GET', '/orders/' + encodeURIComponent(orderId) + '/payments', creds, null);
  if (Array.isArray(payments)) {
    const paid = payments.find((p) => p.payment_status === 'SUCCESS');
    if (paid && paid.cf_payment_id) {
      paymentId = String(paid.cf_payment_id);
    }
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) {
    return jsonResponse_({
      ok: false,
      message: 'Server is busy verifying your payment. Your payment is safe and will be rechecked automatically.',
    });
  }

  try {
    return jsonResponse_(finalizeVerifiedOrder_(orderId, paymentId, Number(order.order_amount)));
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
   3. Time-Trigger Function: Recheck "Unpaid" Orders in PendingOrders
   ============================================================================ */
function recheckUnpaidOrders() {
  const creds = getCashfreeCreds_();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) {
    Logger.log('recheckUnpaidOrders: could not acquire lock, skipping run.');
    return;
  }

  try {
    const pendingSheet = getOrCreateSheet_(CONFIG.PENDING_SHEET_NAME, PENDING_HEADERS);
    const lastRow = pendingSheet.getLastRow();
    if (lastRow < 2) return;

    const values = pendingSheet.getRange(2, 1, lastRow - 1, PENDING_HEADERS.length).getValues();
    let recovered = 0;

    for (let i = 0; i < values.length; i += 1) {
      const row = values[i];
      const orderId = String(row[0] || '').trim();
      const status = String(row[13] || '').trim();
      const rowIndex = i + 2;

      if (!orderId || status !== 'Unpaid') continue;

      const order = cashfreeRequest_('GET', '/orders/' + encodeURIComponent(orderId), creds, null);
      const nowStr = formatIST_(new Date());

      if (order && order.order_status === 'PAID') {
        let paymentId = String(order.cf_order_id || '');
        const payments = cashfreeRequest_('GET', '/orders/' + encodeURIComponent(orderId) + '/payments', creds, null);
        if (Array.isArray(payments)) {
          const paid = payments.find((p) => p.payment_status === 'SUCCESS');
          if (paid && paid.cf_payment_id) paymentId = String(paid.cf_payment_id);
        }

        const finalized = finalizeVerifiedOrder_(orderId, paymentId, Number(order.order_amount));
        if (finalized.ok) {
          recovered += 1;
          Logger.log('Recovered paid order: ' + orderId + ' -> ' + finalized.paymentStatus);
        }
        continue;
      }

      pendingSheet.getRange(rowIndex, 16).setValue(nowStr);
    }

    Logger.log('recheckUnpaidOrders complete. Recovered: ' + recovered);
  } finally {
    lock.releaseLock();
  }
}

/* ============================================================================
   Shared Finalization Helper (Handles Expired Holds -> "Over limit")
   ============================================================================ */
function finalizeVerifiedOrder_(orderId, paymentId, paidAmountINR) {
  const pendingSheet = getOrCreateSheet_(CONFIG.PENDING_SHEET_NAME, PENDING_HEADERS);
  const verifiedSheet = getOrCreateSheet_(CONFIG.VERIFIED_SHEET_NAME, VERIFIED_HEADERS);

  const pLastRow = pendingSheet.getLastRow();
  let foundRowIdx = -1;
  let pendingRow = null;

  if (pLastRow >= 2) {
    const pValues = pendingSheet.getRange(2, 1, pLastRow - 1, PENDING_HEADERS.length).getValues();
    for (let i = 0; i < pValues.length; i += 1) {
      if (String(pValues[i][0] || '').trim() === orderId) {
        foundRowIdx = i + 2;
        pendingRow = pValues[i];
        break;
      }
    }
  }

  if (!pendingRow) {
    return { ok: false, message: 'Order record not found in PendingOrders.' };
  }

  const participantCount = Number(pendingRow[11] || 1);
  const expectedAmount = Number(pendingRow[12] || 0);
  if (Math.abs(paidAmountINR - expectedAmount) > 0.01) {
    return {
      ok: false,
      message: 'Paid amount (₹' + paidAmountINR + ') does not match required total (₹' + expectedAmount + ').',
    };
  }

  const now = new Date();
  const nowMs = now.getTime();
  const nowStr = formatIST_(now);
  const holdExpiresMs = Number(pendingRow[17] || 0);
  const holdExpired = holdExpiresMs > 0 && nowMs > holdExpiresMs;

  let finalStatus = 'Verified';
  if (holdExpired) {
    const seatInfo = getTodaySeatStatus_(now, orderId);
    if (seatInfo.used + participantCount > DAILY_LIMIT) {
      finalStatus = 'Over limit';
    }
  }

  const alreadySaved = valueExistsInColumn_(verifiedSheet, 12, orderId);
  if (!alreadySaved) {
    verifiedSheet.appendRow([
      nowStr,
      pendingRow[2],  // Registration ID
      pendingRow[3],  // Name
      pendingRow[4],  // College
      pendingRow[5],  // Department
      pendingRow[6],  // Year
      pendingRow[7],  // Email
      "'" + String(pendingRow[8] || '').replace(/^'/, ''), // Phone
      pendingRow[9],  // Events
      pendingRow[10], // Team Members
      expectedAmount, // Total Amount
      orderId,        // Order ID
      paymentId,      // Payment ID
      finalStatus,    // "Verified" or "Over limit"
    ]);
  }

  pendingSheet.getRange(foundRowIdx, 14).setValue(finalStatus);
  pendingSheet.getRange(foundRowIdx, 15).setValue(paymentId);
  pendingSheet.getRange(foundRowIdx, 16).setValue(nowStr);

  return {
    ok: true,
    registrationId: pendingRow[2],
    leaderName: pendingRow[3],
    events: String(pendingRow[9] || ''),
    participantCount: participantCount,
    totalAmount: expectedAmount,
    orderId: orderId,
    paymentId: paymentId,
    paymentStatus: finalStatus,
    message: finalStatus === 'Over limit'
      ? 'Payment confirmed, but your 15-minute seat hold expired and today is full. Saved as "Over limit" for organizer review.'
      : 'Payment verified and registration confirmed.',
  };
}

/* ============================================================================
   Daily Seat Counting (Auto-resets at Midnight IST)
   ============================================================================ */
function getTodaySeatStatus_(nowDate, excludeOrderId) {
  const nowMs = nowDate.getTime();
  const todayKey = getISTDateKey_(nowDate);
  const todayDisplayPrefix = Utilities.formatDate(nowDate, CONFIG.TIMEZONE, 'dd/MM/yyyy');

  const verifiedSheet = getOrCreateSheet_(CONFIG.VERIFIED_SHEET_NAME, VERIFIED_HEADERS);
  const pendingSheet = getOrCreateSheet_(CONFIG.PENDING_SHEET_NAME, PENDING_HEADERS);

  let used = 0;

  const vLastRow = verifiedSheet.getLastRow();
  if (vLastRow >= 2) {
    const vValues = verifiedSheet.getRange(2, 1, vLastRow - 1, VERIFIED_HEADERS.length).getValues();
    for (let i = 0; i < vValues.length; i += 1) {
      const dateStr = String(vValues[i][0] || '').trim();
      const rowOrderId = String(vValues[i][11] || '').trim();
      const status = String(vValues[i][13] || '').trim();
      if (excludeOrderId && rowOrderId === excludeOrderId) continue;
      if (dateStr.indexOf(todayDisplayPrefix) === 0 && (status === 'Verified' || status === 'Over limit')) {
        const teamStr = String(vValues[i][9] || '').trim();
        const memberCount = (teamStr && teamStr !== 'None (Solo)')
          ? teamStr.split(',').filter((s) => s.trim().length > 0).length
          : 0;
        used += 1 + memberCount;
      }
    }
  }

  const pLastRow = pendingSheet.getLastRow();
  if (pLastRow >= 2) {
    const pValues = pendingSheet.getRange(2, 1, pLastRow - 1, PENDING_HEADERS.length).getValues();
    for (let j = 0; j < pValues.length; j += 1) {
      const orderId = String(pValues[j][0] || '').trim();
      const status = String(pValues[j][13] || '').trim();
      const dateKey = String(pValues[j][16] || '').trim();
      const holdExpiresMs = Number(pValues[j][17] || 0);
      if (excludeOrderId && orderId === excludeOrderId) continue;
      if (status === 'Unpaid' && dateKey === todayKey && holdExpiresMs > nowMs) {
        used += Number(pValues[j][11] || 1);
      }
    }
  }

  return {
    used: used,
    left: Math.max(0, DAILY_LIMIT - used),
    dateKey: todayKey,
  };
}

function getISTDateKey_(date) {
  return Utilities.formatDate(date, CONFIG.TIMEZONE, 'yyyy-MM-dd');
}

/* ============================================================================
   Cashfree API Helpers (Reads Keys ONLY from Script Properties)
   ============================================================================ */
function getCashfreeCreds_() {
  const props = PropertiesService.getScriptProperties();
  const appId = String(props.getProperty('CASHFREE_APP_ID') || '').trim();
  const secretKey = String(props.getProperty('CASHFREE_SECRET_KEY') || '').trim();
  if (!appId || !secretKey) {
    throw new Error('Missing CASHFREE_APP_ID or CASHFREE_SECRET_KEY in Apps Script Script Properties.');
  }
  return { appId: appId, secretKey: secretKey };
}

function cashfreeRequest_(method, path, creds, payload) {
  const options = {
    method: method.toLowerCase(),
    headers: {
      'x-client-id': creds.appId,
      'x-client-secret': creds.secretKey,
      'x-api-version': CONFIG.CASHFREE_API_VERSION,
      Accept: 'application/json',
    },
    muteHttpExceptions: true,
  };
  if (payload !== null && payload !== undefined) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(payload);
  }
  const res = UrlFetchApp.fetch(CONFIG.CASHFREE_API_BASE + path, options);
  const text = res.getContentText();
  try {
    return JSON.parse(text);
  } catch (e) {
    Logger.log('Cashfree non-JSON response (' + res.getResponseCode() + '): ' + text);
    return null;
  }
}

/* ============================================================================
   Validation & Sheet Helpers
   ============================================================================ */
function validatePayload_(data) {
  if (!data || typeof data !== 'object') {
    return { ok: false, message: 'Invalid submission data.' };
  }

  const leaderName = cleanText_(data.leaderName, 80);
  const email = cleanText_(data.email, 120).toLowerCase();
  const phone = normalizePhone_(data.phone);
  const college = cleanText_(data.college, 140);
  const department = cleanText_(data.department, 80);
  const year = cleanText_(data.year, 30);

  if (leaderName.length < 2) return { ok: false, message: 'Please enter a valid full name (at least 2 characters).' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { ok: false, message: 'Please enter a valid email address.' };
  if (!/^[6-9]\d{9}$/.test(phone)) return { ok: false, message: 'Please enter a valid 10-digit Indian mobile number.' };
  if (college.length < 2) return { ok: false, message: 'Please enter your college name.' };
  if (department.length < 2) return { ok: false, message: 'Please enter your department.' };
  if (CONFIG.ALLOWED_YEARS.indexOf(year) === -1) return { ok: false, message: 'Please select a valid year of study.' };
  if (!Array.isArray(data.events) || data.events.length === 0) return { ok: false, message: 'Please select at least one technical event.' };

  const validEvents = [];
  const seenEvents = {};
  for (let i = 0; i < data.events.length; i += 1) {
    const ev = cleanText_(data.events[i], 60);
    if (CONFIG.ALLOWED_EVENTS.indexOf(ev) === -1) return { ok: false, message: 'Invalid event selection: ' + ev };
    if (!seenEvents[ev]) {
      seenEvents[ev] = true;
      validEvents.push(ev);
    }
  }

  const rawMembers = Array.isArray(data.teamMembers) ? data.teamMembers : [];
  const teamMembers = [];
  for (let j = 0; j < rawMembers.length; j += 1) {
    const memberName = cleanText_(rawMembers[j], 80);
    if (memberName.length > 0) teamMembers.push(memberName);
  }
  if (teamMembers.length > CONFIG.MAX_TEAM_MEMBERS) {
    return { ok: false, message: 'Maximum ' + CONFIG.MAX_TEAM_MEMBERS + ' additional team members allowed.' };
  }

  return {
    ok: true,
    entry: {
      leaderName: leaderName,
      email: email,
      phone: phone,
      college: college,
      department: department,
      year: year,
      events: validEvents,
      teamMembers: teamMembers,
    },
  };
}

function getOrCreateSheet_(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('This script must be bound to a Google Sheet (Extensions -> Apps Script).');
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    const headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setFontWeight('bold');
    headerRange.setBackground('#0d1530');
    headerRange.setFontColor('#00e5ff');
    sheet.setFrozenRows(1);
    sheet.autoResizeColumns(1, headers.length);
  }
  return sheet;
}

function valueExistsInColumn_(sheet, colIndex, targetValue) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return false;
  const colValues = sheet.getRange(2, colIndex, lastRow - 1, 1).getValues();
  const target = String(targetValue || '').trim();
  for (let i = 0; i < colValues.length; i += 1) {
    if (String(colValues[i][0] || '').trim() === target) return true;
  }
  return false;
}

function cleanText_(val, maxLen) {
  if (typeof val !== 'string') return '';
  return val.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function normalizePhone_(val) {
  let digits = String(val || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.indexOf('91') === 0) digits = digits.slice(2);
  if (digits.length === 11 && digits.indexOf('0') === 0) digits = digits.slice(1);
  return digits;
}

function sanitizeCell_(val) {
  const str = String(val || '');
  return /^[=+\-@\t\r]/.test(str) ? "'" + str : str;
}

function generateRegistrationId_(now) {
  const stamp = Utilities.formatDate(now, CONFIG.TIMEZONE, 'MMddHHmm');
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let rand = '';
  for (let i = 0; i < 4; i += 1) rand += chars.charAt(Math.floor(Math.random() * chars.length));
  return 'TV27-' + stamp + '-' + rand;
}

function formatIST_(date) {
  return Utilities.formatDate(date, CONFIG.TIMEZONE, 'dd/MM/yyyy hh:mm:ss a') + ' IST';
}

function jsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
