import {randomBytes,randomInt,createHmac,timingSafeEqual} from 'node:crypto';
import bcrypt from 'bcryptjs';
import User from '../models/userModel.js';
import EmailOtp from '../models/emailOtpModel.js';
import {normalEmail,isCampusEmail,rateLimit} from './emailVerification.js';
import {smtpConfigured,sendVerificationCode} from './otpMailer.js';
import {fail} from './marketplace.js';
const digest=s=>createHmac('sha256',process.env.JWT_SECRET).update(s).digest('hex');
const invalid=()=>fail('Code invalid, expired or already used. Request a new code.');
export async function requestPasswordReset(value,ip){
 if(typeof value!=='string'||!isCampusEmail(normalEmail(value)))fail('Use your official @nith.ac.in email.');
 if(!smtpConfigured())fail('Email service temporarily unavailable.',503);
 const email=normalEmail(value),id='reset:'+email;
 await rateLimit('reset-send-ip',String(ip),20);await rateLimit('reset-send-email',email,5);
 const challengeId=randomBytes(24).toString('hex'),now=new Date();
 const u=await User.findOne({email,role:'customer',status:'active'});
 // Identical public response for missing, inactive and staff accounts.
 if(u){const code=String(randomInt(0,1000000)).padStart(6,'0');const context='reset:'+u._id+':'+digest(u.password);
 try{await EmailOtp.findOneAndUpdate({_id:id,sentAt:{$lte:new Date(now-60000)}},{$set:{context,challengeId,digest:digest(email+':'+challengeId+':'+code),attempts:0,sentAt:now,expiresAt:new Date(+now+600000)}},{upsert:true});}
 catch(e){if(e.code===11000)return {message:'If an eligible account exists, a code has been sent. Check your inbox and spam folder.',challengeId, retryAfter:60};throw e;}
 try{await sendVerificationCode(email,code,'password-reset');}catch{await EmailOtp.deleteOne({_id:id,challengeId});fail('Email service temporarily unavailable.',503);}}
 return {message:'If an eligible account exists, a code has been sent. Check your inbox and spam folder.',challengeId,retryAfter:60};
}
export async function resetPassword(body,ip){
 await rateLimit('reset-verify-ip',String(ip),60);
 const {challengeId,otp,password}=body,email=normalEmail(body.email);
 if(typeof password!=='string'||password.length<8||Buffer.byteLength(password)>72)fail('Use a password of at least 8 characters (maximum 72 UTF-8 bytes).');
 if(!isCampusEmail(email)||typeof challengeId!=='string'||!/^[a-f0-9]{48}$/.test(challengeId)||typeof otp!=='string'||!/^\d{6}$/.test(otp))invalid();
 const u=await User.findOne({email,role:'customer',status:'active'});if(!u)invalid();
 const context='reset:'+u._id+':'+digest(u.password),query={_id:'reset:'+email,context,challengeId,expiresAt:{$gt:new Date()},attempts:{$lt:5}};
 const record=await EmailOtp.findOneAndUpdate(query,{$inc:{attempts:1}},{new:true});if(!record)invalid();
 const a=Buffer.from(record.digest,'hex'),b=Buffer.from(digest(email+':'+challengeId+':'+otp),'hex');if(a.length!==b.length||!timingSafeEqual(a,b))invalid();
 const hash=await bcrypt.hash(password,10);
 const consumed=await EmailOtp.findOneAndDelete({_id:record._id,context,challengeId,digest:record.digest,expiresAt:{$gt:new Date()}});if(!consumed)invalid();
 const result=await User.updateOne({_id:u._id,password:u.password,role:'customer',status:'active'},{$set:{password:hash},$inc:{sessionVersion:1}});if(result.modifiedCount!==1)invalid();
 return {message:'Password reset. Sign in with your new password.'};
}
