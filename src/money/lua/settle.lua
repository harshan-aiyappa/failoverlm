-- Settle a hold: release it, and add what the attempt really spent.
--
-- Exercise 4 (S4), with reserve.lua. The spec is test/budget-holds.test.ts.
--
-- KEYS[i]  the same budget hashes the hold was reserved against
-- ARGV[1]  hold id
-- ARGV[2]  hold amount, micro-dollars (as reserved)
-- ARGV[3]  actual spend, micro-dollars
-- ARGV[4]  now, ms since the epoch
-- ARGV[5]  when every key this script writes may go, ms since the epoch
--
-- Returns 1 when this call counted, 0 when the hold was already settled (a
-- retried settle must change nothing).
--
-- Decided 11 Dec 2026: an open hold (in KEYS[i]..':exp') releases its STORED
-- amount (KEYS[i]..':amt'), never ARGV[2]; its ':amt' entry becomes a settled
-- marker that lives as long as the day. A hold that is neither open nor
-- marked (swept, offline, lost in a restart) adds the spend and is marked.
--
-- Exercise 4, given 14 Dec 2026. Each scope decides on its own, from what it
-- stores, in one of three cases:
--
--   open     (in ':exp')         release the stored amount, add the spend, mark
--   settled  (marker in ':amt')  nothing: a repeat counts once
--   unknown  (neither)           add the spend, mark: swept after its expiry,
--                                reserved while Valkey was unreachable, or
--                                lost in a restart; nothing to release
--
-- Reads and decisions first, writes last (see reserve.lua). ARGV[2], the
-- amount the caller thinks it holds, is never used: the store releases what it
-- stored, so a caller with a wrong number can't change `held`.

-- ARGV[4] (now) isn't needed: open means "in ':exp'", whether or not its
-- expiry has passed, so a slow request settled before any sweep releases its
-- own hold, once.

local SETTLED = 's'
local id = ARGV[1]
local actual = tonumber(ARGV[3])
local keysExpireAt = ARGV[5]

-- 1. Read and decide.
local plans = {}
for i, key in ipairs(KEYS) do
  local open = redis.call('ZSCORE', key .. ':exp', id)
  local stored = redis.call('HGET', key .. ':amt', id)
  if open then
    local held = tonumber(redis.call('HGET', key, 'held')) or 0
    plans[i] = { key = key, release = math.min(tonumber(stored) or 0, held), open = true }
  elseif stored == SETTLED then
    plans[i] = false
  else
    plans[i] = { key = key, release = 0, open = false }
  end
end

-- 2. Write.
local counted = 0
for _, plan in ipairs(plans) do
  if plan then
    local key = plan.key
    if plan.open then redis.call('ZREM', key .. ':exp', id) end
    if plan.release > 0 then redis.call('HINCRBY', key, 'held', -plan.release) end
    redis.call('HINCRBY', key, 'spent', actual)
    -- The marker lives as long as the day's counters, so a retry is exact
    -- for as long as anyone could send one.
    redis.call('HSET', key .. ':amt', id, SETTLED)
    redis.call('PEXPIREAT', key, keysExpireAt)
    redis.call('PEXPIREAT', key .. ':exp', keysExpireAt)
    redis.call('PEXPIREAT', key .. ':amt', keysExpireAt)
    counted = 1
  end
end
return counted
