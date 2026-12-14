-- Reset one scope's spend from the ledger, and mark every hold the ledger
-- counted as settled, so the settle that may still arrive for it counts nothing.
--
-- KEYS[1]    the budget hash of one scope (a tenant's day, a feature's day)
-- ARGV[1]    the ledger's spend for the scope, micro-dollars; '' leaves `spent`
--            alone (the TypeScript side sends ids in chunks and sets the spend
--            with the last one)
-- ARGV[2]    when every key this script writes may go, ms since the epoch
-- ARGV[3..]  hold ids (the ledger's attempt ids) the spend above includes
--
-- Returns the number of holds it released (they were still open).
--
-- Without the marks, a row written before the rebuild reads the ledger and
-- settled after it writes was counted twice: once in the spend set here, once
-- by its settle (found at checkpoint 2, 11 Dec 2026). With them, each counted
-- hold is in one of the states settle.lua knows:
--
--   open     release its stored amount, mark it: the spend is in ARGV[1]
--   settled  nothing: its settle already landed, and ARGV[1] includes it
--   unknown  mark it (its hold expired, or was reserved while Valkey was
--            unreachable, or Valkey restarted): nothing to release
--
-- Reads first, writes last, as in reserve.lua and settle.lua.

local SETTLED = 's'
local key = KEYS[1]
local keysExpireAt = ARGV[2]
local CHUNK = 1000

-- 1. Read.
local open, release = {}, 0
local held = tonumber(redis.call('HGET', key, 'held')) or 0
for n = 3, #ARGV do
  local id = ARGV[n]
  if redis.call('ZSCORE', key .. ':exp', id) then
    open[#open + 1] = id
    release = release + (tonumber(redis.call('HGET', key .. ':amt', id)) or 0)
  end
end
release = math.min(release, held)

-- 2. Write.
for first = 1, #open, CHUNK do
  redis.call('ZREM', key .. ':exp', unpack(open, first, math.min(first + CHUNK - 1, #open)))
end
if release > 0 then redis.call('HINCRBY', key, 'held', -release) end
local marks = {}
for n = 3, #ARGV do
  marks[#marks + 1] = ARGV[n]
  marks[#marks + 1] = SETTLED
  if #marks >= 2 * CHUNK then
    redis.call('HSET', key .. ':amt', unpack(marks))
    marks = {}
  end
end
if #marks > 0 then redis.call('HSET', key .. ':amt', unpack(marks)) end
if ARGV[1] ~= '' then redis.call('HSET', key, 'spent', ARGV[1]) end
redis.call('PEXPIREAT', key, keysExpireAt)
redis.call('PEXPIREAT', key .. ':exp', keysExpireAt)
redis.call('PEXPIREAT', key .. ':amt', keysExpireAt)
return #open
