import { NextFunction, Request, Response } from 'express'

const verifyRole = (allowedRoles: number[]) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<any> => {
    if (req.role == null || !allowedRoles.includes(Number(req.role))) {
      return res.status(403).json({ code: 'FORBIDDEN' })
    }
    next()
  }
}

export default verifyRole
