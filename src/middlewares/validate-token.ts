import { NextFunction, Request, Response } from 'express'
import jwt from 'jsonwebtoken'

import { ACCESS_DENIED } from '../labels/labels'

export interface UserPayload {
  firstName: string
  lastName: string
  email: string
  id: string
  role: string
}

const verifyToken = async (req: Request, res: Response, next: NextFunction): Promise<any> => {
  const authHeader = req.headers.authorization

  const token = /^Bearer (\S+)$/i.exec(authHeader ?? '')?.[1]
  if (!token) return res.status(401).json({ code: 'ACCESS_TOKEN_MISSING', message: ACCESS_DENIED })
  try {
    const ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET ?? ''
    const verified = jwt.verify(token, ACCESS_TOKEN_SECRET) as UserPayload
    req.user = verified
    req.role = verified.role
    next()
  } catch (error) {
    return res.status(401).json({ code: error instanceof jwt.TokenExpiredError ? 'ACCESS_TOKEN_EXPIRED' : 'ACCESS_TOKEN_INVALID' })
  }
}

export default verifyToken
