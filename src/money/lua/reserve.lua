-- Reserve a hold against every budget scope at once, or against none.
--
-- Exercise 4 (S4): make holds crash-safe, so that test/budget-holds.test.ts
-- passes with its `todo` marker removed. That file is the spec.
--
-- KEYS[i]    the budget hash of scope i (a tenant's day, a feature's day):
--            fields `spent` and `held`, integer micro-dollars
-- ARGV[1]    hold id, unique per attempt
-- ARGV[2]    hold amount, micro-dollars
-- ARGV[3]    now, ms since the epoch (passed in, never read from the server,
--            so tests can move time)
-- ARGV[4]    when the hold expires if it's never settled, ms since the epoch
-- ARGV[5]    when every key this script writes may go (the day's counters and
--            the keys derived from them), ms since the epoch: PEXPIREAT
-- ARGV[5+i]  the cap of scope i, micro-dollars
--
-- Returns 0 when the hold is reserved, or i when scope i can't take it (and
-- then nothing is reserved anywhere).
--
-- Besides KEYS you may use keys derived from them (KEYS[i] .. ':holds') on
-- this single-node store. (A cluster would need every key passed in KEYS; not a
-- v1 concern.) Every key the script writes gets ARGV[5] as its expiry, so a
-- reserve is one round trip.
--
-- Decided 11 Dec 2026 (docs/learn/05, "Holds must expire"): per scope,
-- KEYS[i]..':exp' (sorted set, hold id -> expiry) and KEYS[i]..':amt' (hash,
-- hold id -> amount, or a settled marker); sweep every hold whose expiry has
-- passed (expiry < now) before the check; the day's expiry on every key.
--
-- Called through EVALSHA by src/money/budget-store.ts. Integers only: Lua
-- numbers are doubles, exact up to 2^53 micro-dollars ($9 billion).
--
-- Exercise 4, given 14 Dec 2026. Three phases, in this order, because a
-- script is atomic but not transactional: an error part way keeps the writes
-- made before it. So every read and every decision comes first, and the
-- writes come last, where nothing can fail half way through a decision.
--
--   1. read   per scope: spent, held, and the holds whose expiry has passed
--   2. check  per scope: spent + (held - expired) + hold <= cap
--   3. write  per scope: take the expired holds out; then, only if every
--             scope had room, add this hold; give every key the day's expiry
--
-- The sweep is written even when the reserve is refused: an expired hold is
-- dead whatever happens to this request, and leaving it would refuse the next
-- request for nothing.

local id = ARGV[1]
local amount = tonumber(ARGV[2])
local keysExpireAt = ARGV[5]
-- The range bound is built from the caller's string, never from a Lua number:
-- '..' formats a number with 14 significant digits ('(' .. 1e15 is '(1e+15').
-- (Numbers passed to redis.call() as arguments are converted exactly.)
local before = '(' .. ARGV[3]

-- Calls that take many ids go in chunks: unpack() fails past about 8,000
-- values, and the sweep must take every expired hold, however many.
local CHUNK = 1000
local function chunked(command, key, ids)
  local out = {}
  for first = 1, #ids, CHUNK do
    local part = redis.call(command, key, unpack(ids, first, math.min(first + CHUNK - 1, #ids)))
    if type(part) == 'table' then
      for _, value in ipairs(part) do out[#out + 1] = value end
    end
  end
  return out
end

-- 1. Read. '(' makes the range exclusive: a hold still counts at the very
-- moment of its expiry and is expired once that moment has passed.
local scopes = {}
for i, key in ipairs(KEYS) do
  local expired = redis.call('ZRANGEBYSCORE', key .. ':exp', '-inf', before)
  local release = 0
  if #expired > 0 then
    -- A missing amount reads as false; tonumber(false) is nil, so 'or 0'.
    for _, stored in ipairs(chunked('HMGET', key .. ':amt', expired)) do
      release = release + (tonumber(stored) or 0)
    end
  end
  local counters = redis.call('HMGET', key, 'spent', 'held')
  local spent = tonumber(counters[1]) or 0
  local held = tonumber(counters[2]) or 0
  -- held never goes below 0, even if the keys disagree (one deleted by hand).
  release = math.min(release, held)
  scopes[i] = { key = key, expired = expired, release = release, spent = spent, held = held - release }
end

-- 2. Check every scope before writing anything.
local refused = 0
for i, scope in ipairs(scopes) do
  if scope.spent + scope.held + amount > tonumber(ARGV[5 + i]) then
    refused = i
    break
  end
end

-- 3. Write.
for _, scope in ipairs(scopes) do
  local key = scope.key
  if #scope.expired > 0 then
    redis.call('ZREMRANGEBYSCORE', key .. ':exp', '-inf', before)
    -- The swept hold's amount goes; a settle that arrives later finds it
    -- neither open nor settled, adds its spend and marks it (settle.lua).
    chunked('HDEL', key .. ':amt', scope.expired)
    if scope.release > 0 then redis.call('HINCRBY', key, 'held', -scope.release) end
  end
  if refused == 0 then
    redis.call('HINCRBY', key, 'held', amount)
    redis.call('ZADD', key .. ':exp', ARGV[4], id)
    redis.call('HSET', key .. ':amt', id, amount)
  end
  -- Every key this script may have written gets the day's expiry. On a key
  -- that doesn't exist (an empty sorted set is deleted) it does nothing.
  if refused == 0 or #scope.expired > 0 then
    redis.call('PEXPIREAT', key, keysExpireAt)
    redis.call('PEXPIREAT', key .. ':exp', keysExpireAt)
    redis.call('PEXPIREAT', key .. ':amt', keysExpireAt)
  end
end
return refused
