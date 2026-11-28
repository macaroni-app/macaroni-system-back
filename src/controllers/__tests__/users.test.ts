import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('bcrypt', () => ({
  default: {
    genSalt: vi.fn(),
    hash: vi.fn()
  }
}))

import bcrypt from 'bcrypt'
import jwt from 'jsonwebtoken'

import { DUPLICATE_RECORD, INVALID_CREDENTIALS, INVALID_PASSWORD_LENGTH, MISSING_FIELDS_REQUIRED, NOT_FOUND } from '../../labels/labels'
import Role from '../../models/roles'
import { userService } from '../../services/users'
import usersController from '../users'

const buildResponse = () => {
  const response = {
    status: vi.fn(),
    json: vi.fn(),
    sendStatus: vi.fn(),
    cookie: vi.fn(),
    clearCookie: vi.fn()
  }
  response.status.mockReturnValue(response)
  response.json.mockReturnValue(response)
  response.sendStatus.mockReturnValue(response)
  response.cookie.mockReturnValue(response)
  response.clearCookie.mockReturnValue(response)
  return response
}

const buildRequest = (overrides: Record<string, unknown> = {}): Record<string, any> => ({
  body: {},
  params: {},
  query: {},
  cookies: {},
  ...overrides
})

const buildUser = (overrides: Record<string, unknown> = {}): Record<string, any> => ({
  _id: 'user-id',
  id: 'user-id',
  _doc: {
    _id: 'user-id',
    firstName: 'Ana',
    lastName: 'Gomez',
    email: 'ana@test.com',
    refreshToken: []
  },
  firstName: 'Ana',
  lastName: 'Gomez',
  email: 'ana@test.com',
  role: {
    _id: 'role-id'
  },
  refreshToken: [],
  isActive: true,
  isValidPassword: vi.fn().mockResolvedValue(true),
  ...overrides
})

describe('usersController auth', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('returns not found when login user does not exist', async () => {
    const req = buildRequest({
      body: {
        email: 'missing@test.com',
        password: 'secret'
      }
    })
    const res = buildResponse()
    vi.spyOn(userService, 'getOne').mockResolvedValue(null as never)

    await usersController.login(req as never, res as never)

    expect(res.status).toHaveBeenCalledWith(404)
    expect(res.json).toHaveBeenCalledWith({
      status: 404,
      message: NOT_FOUND
    })
  })

  it('returns invalid credentials when login password is invalid', async () => {
    const req = buildRequest({
      body: {
        email: 'ana@test.com',
        password: 'wrong'
      }
    })
    const res = buildResponse()
    vi.spyOn(userService, 'getOne').mockResolvedValue(buildUser({
      isValidPassword: vi.fn().mockResolvedValue(false)
    }) as never)

    await usersController.login(req as never, res as never)

    expect(res.status).toHaveBeenCalledWith(404)
    expect(res.json).toHaveBeenCalledWith({
      status: 404,
      message: INVALID_CREDENTIALS
    })
  })

  function sessionFixture(tokens: string[] = []) {
    vi.stubEnv('REFRESH_TOKEN_SECRET', 'test-refresh')
    vi.stubEnv('ACCESS_TOKEN_SECRET', 'test-access')
    let stored = tokens
    vi.spyOn(Role, 'findById').mockResolvedValue({ code: 3000 } as never)
    vi.spyOn(userService, 'getOne').mockImplementation(async () =>
      buildUser({ refreshToken: [...stored] }) as never)
    vi.spyOn(userService, 'replaceRefreshTokens').mockImplementation(async (user, next) => {
      if (JSON.stringify(user.refreshToken) !== JSON.stringify(stored)) return false
      stored = next
      return true
    })
    return () => stored
  }

  const invoke = async (action: 'login' | 'refreshToken' | 'logout', cookie?: string) => {
    const res = buildResponse()
    await usersController[action](buildRequest({ body: { email: 'ana@test.com', password: 'ok' },
      cookies: cookie ? { jwt: cookie } : {} }) as never, res as never)
    return res
  }

  it('creates independent login sessions and rotates a legacy token once for concurrent callers', async () => {
    const legacy = jwt.sign({ id: 'user-id', email: 'ana@test.com', iat: Math.floor(Date.now()/1000)-900 },
      'test-refresh', { expiresIn: '1d' })
    const stored = sessionFixture([legacy])
    const login = await invoke('login')
    const other = login.cookie.mock.calls[0][1]
    expect(login.cookie.mock.calls[0][2]).toMatchObject({ httpOnly: true, maxAge: 86400000 })
    const [first, second] = await Promise.all([invoke('refreshToken', legacy), invoke('refreshToken', legacy)])
    const rotated = first.cookie.mock.calls[0][1]
    expect(second.cookie.mock.calls[0][1]).toBe(rotated)
    expect(stored().sort()).toEqual([other, rotated].sort())
    expect(first.json.mock.calls[0][0].accessToken).toBeTruthy()
    await invoke('logout', legacy)
    expect(stored()).toEqual([other])
    expect((await invoke('refreshToken', legacy)).status).toHaveBeenCalledWith(401)
  })

  it('rejects missing, expired, revoked, and out-of-grace sessions without affecting other devices', async () => {
    vi.useFakeTimers()
    const stored = sessionFixture()
    const login = await invoke('login')
    const token = login.cookie.mock.calls[0][1]
    const rotated = (await invoke('refreshToken', token)).cookie.mock.calls[0][1]
    vi.advanceTimersByTime(60000)
    for (const bad of [undefined, 'invalid', token]) {
      expect((await invoke('refreshToken', bad)).json).toHaveBeenCalledWith({ code: 'SESSION_INVALID' })
    }
    expect(stored()).toEqual([rotated])
    vi.advanceTimersByTime(86400000)
    expect((await invoke('refreshToken', rotated)).status).toHaveBeenCalledWith(401)
    expect((await invoke('logout')).sendStatus).toHaveBeenCalledWith(204)
  })

  it('replaces the current login and keeps its logout isolated from another login', async () => {
    const stored = sessionFixture()
    const a = (await invoke('login')).cookie.mock.calls[0][1]
    const b = (await invoke('login')).cookie.mock.calls[0][1]
    const c = (await invoke('login', a)).cookie.mock.calls[0][1]
    expect(stored().sort()).toEqual([b, c].sort())
    const logout = await invoke('logout', c)
    expect(logout.clearCookie).toHaveBeenCalledWith('jwt', expect.objectContaining({ httpOnly: true }))
    expect(stored()).toEqual([b])
    expect((await invoke('refreshToken', c)).status).toHaveBeenCalledWith(401)
  })
})

describe('usersController user management', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('rejects storing a user with missing required fields', async () => {
    const req = buildRequest({
      body: {
        firstName: 'Ana'
      }
    })
    const res = buildResponse()

    await usersController.store(req as never, res as never)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.json).toHaveBeenCalledWith({
      status: 400,
      isStored: false,
      message: MISSING_FIELDS_REQUIRED
    })
  })

  it('rejects storing a user with a short password', async () => {
    const req = buildRequest({
      body: {
        firstName: 'Ana',
        lastName: 'Gomez',
        email: 'ana@test.com',
        password: '123'
      }
    })
    const res = buildResponse()

    await usersController.store(req as never, res as never)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.json).toHaveBeenCalledWith({
      status: 400,
      isStored: false,
      message: INVALID_PASSWORD_LENGTH
    })
  })

  it('rejects storing a duplicated email', async () => {
    const req = buildRequest({
      body: {
        firstName: 'Ana',
        lastName: 'Gomez',
        email: 'ana@test.com',
        password: '123456'
      }
    })
    const res = buildResponse()
    vi.spyOn(userService, 'getOne').mockResolvedValue(buildUser() as never)

    await usersController.store(req as never, res as never)

    expect(res.sendStatus).toHaveBeenCalledWith(409)
  })

  it('stores a user with an explicit role', async () => {
    const req = buildRequest({
      body: {
        firstName: 'Ana',
        lastName: 'Gomez',
        email: 'ana@test.com',
        password: '123456',
        role: 'role-id'
      }
    })
    const res = buildResponse()
    vi.spyOn(userService, 'getOne').mockResolvedValue(null as never)
    vi.spyOn(Role, 'findOne').mockResolvedValue({ _id: 'role-id' } as never)
    vi.spyOn(userService, 'store').mockResolvedValue({ id: 'user-id' } as never)

    await usersController.store(req as never, res as never)

    expect(Role.findOne).toHaveBeenCalledWith({ _id: 'role-id' })
    expect(userService.store).toHaveBeenCalledWith(expect.objectContaining({
      role: 'role-id'
    }))
    expect(res.status).toHaveBeenCalledWith(201)
  })

  it('stores a user with the default role when role is missing', async () => {
    const req = buildRequest({
      body: {
        firstName: 'Ana',
        lastName: 'Gomez',
        email: 'ana@test.com',
        password: '123456'
      }
    })
    const res = buildResponse()
    vi.spyOn(userService, 'getOne').mockResolvedValue(null as never)
    vi.spyOn(Role, 'findOne').mockResolvedValue({ _id: 'default-role-id' } as never)
    vi.spyOn(userService, 'store').mockResolvedValue({ id: 'user-id' } as never)

    await usersController.store(req as never, res as never)

    expect(Role.findOne).toHaveBeenCalledWith({ code: 2001 })
    expect(userService.store).toHaveBeenCalledWith(expect.objectContaining({
      role: 'default-role-id'
    }))
    expect(res.status).toHaveBeenCalledWith(201)
  })

  it('rejects updating a user with missing required fields', async () => {
    const req = buildRequest({
      params: {
        id: 'user-id'
      },
      body: {
        firstName: 'Ana'
      }
    })
    const res = buildResponse()

    await usersController.update(req as never, res as never)

    expect(res.status).toHaveBeenCalledWith(400)
  })

  it('rejects updating a user when the new email is duplicated', async () => {
    const req = buildRequest({
      params: {
        id: 'user-id'
      },
      body: {
        firstName: 'Ana',
        lastName: 'Gomez',
        email: 'new@test.com'
      }
    })
    const res = buildResponse()
    vi.spyOn(userService, 'getOne')
      .mockResolvedValueOnce(buildUser({ email: 'old@test.com' }) as never)
      .mockResolvedValueOnce(buildUser({ email: 'new@test.com' }) as never)

    await usersController.update(req as never, res as never)

    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.json).toHaveBeenCalledWith({
      status: 400,
      isStored: false,
      message: DUPLICATE_RECORD
    })
  })

  it('updates a user successfully', async () => {
    const req = buildRequest({
      params: {
        id: 'user-id'
      },
      body: {
        firstName: 'Ana',
        lastName: 'Gomez',
        email: 'ana@test.com'
      }
    })
    const res = buildResponse()
    vi.spyOn(userService, 'getOne').mockResolvedValue(buildUser() as never)
    vi.spyOn(userService, 'update').mockResolvedValue(1 as never)

    await usersController.update(req as never, res as never)

    expect(userService.update).toHaveBeenCalledWith('user-id', expect.objectContaining({
      firstName: 'Ana',
      updatedAt: expect.any(Date)
    }))
    expect(res.status).toHaveBeenCalledWith(201)
    expect(res.json).toHaveBeenCalledWith({
      status: 201,
      isUpdated: true,
      data: 'user-id'
    })
  })

  it('rejects change password when password is missing', async () => {
    const req = buildRequest({
      params: {
        id: 'user-id'
      }
    })
    const res = buildResponse()

    await usersController.changePassword(req as never, res as never)

    expect(res.status).toHaveBeenCalledWith(400)
  })

  it('returns not found when changing password for a missing user', async () => {
    const req = buildRequest({
      params: {
        id: 'user-id'
      },
      body: {
        password: '123456'
      }
    })
    const res = buildResponse()
    vi.spyOn(userService, 'getOne').mockResolvedValue(null as never)

    await usersController.changePassword(req as never, res as never)

    expect(res.status).toHaveBeenCalledWith(404)
  })

  it('hashes and updates password successfully', async () => {
    const req = buildRequest({
      params: {
        id: 'user-id'
      },
      body: {
        password: '123456'
      }
    })
    const res = buildResponse()
    vi.spyOn(userService, 'getOne').mockResolvedValue(buildUser() as never)
    vi.spyOn(userService, 'update').mockResolvedValue(1 as never)
    vi.mocked(bcrypt.genSalt).mockResolvedValue('salt' as never)
    vi.mocked(bcrypt.hash).mockResolvedValue('hashed-password' as never)

    await usersController.changePassword(req as never, res as never)

    expect(bcrypt.hash).toHaveBeenCalledWith('123456', 'salt')
    expect(userService.update).toHaveBeenCalledWith('user-id', expect.objectContaining({
      password: 'hashed-password',
      updatedAt: expect.any(Date)
    }))
    expect(res.status).toHaveBeenCalledWith(201)
  })

  it('rejects change is active when value is missing', async () => {
    const req = buildRequest({
      params: {
        id: 'user-id'
      },
      body: {}
    })
    const res = buildResponse()

    await usersController.changeIsActive(req as never, res as never)

    expect(res.status).toHaveBeenCalledWith(400)
  })

  it('returns not found when changing active status for a missing user', async () => {
    const req = buildRequest({
      params: {
        id: 'user-id'
      },
      body: {
        isActive: false
      }
    })
    const res = buildResponse()
    vi.spyOn(userService, 'getOne').mockResolvedValue(null as never)

    await usersController.changeIsActive(req as never, res as never)

    expect(res.status).toHaveBeenCalledWith(404)
  })

  it('rejects change is active when user already has the requested state', async () => {
    const req = buildRequest({
      params: {
        id: 'user-id'
      },
      body: {
        isActive: true
      }
    })
    const res = buildResponse()
    vi.spyOn(userService, 'getOne').mockResolvedValue(buildUser({ isActive: true }) as never)

    await usersController.changeIsActive(req as never, res as never)

    expect(res.status).toHaveBeenCalledWith(404)
    expect(res.json).toHaveBeenCalledWith({
      status: 400,
      isUpdated: false,
      message: 'Ya se encuentra en el estado "Activo"'
    })
  })

  it('changes active status successfully', async () => {
    const req = buildRequest({
      params: {
        id: 'user-id'
      },
      body: {
        isActive: false
      }
    })
    const res = buildResponse()
    vi.spyOn(userService, 'getOne').mockResolvedValue(buildUser({ isActive: true }) as never)
    vi.spyOn(userService, 'updateIsActive').mockResolvedValue({ acknowledged: true } as never)

    await usersController.changeIsActive(req as never, res as never)

    expect(userService.updateIsActive).toHaveBeenCalledWith('user-id', false)
    expect(res.status).toHaveBeenCalledWith(200)
  })
})
