const express = require('express');
const router = express.Router();
const mongoose = require("mongoose");
const checkAuth = require("../middlewares/checkAuth")
const User = require("../models/user")
const Contact = require("../models/contact")
const Notification = require("../models/notifiaction")
const channelPopulateConfig = require("../utils/chanelPopulate");
const Chat = require("../models/chat");
const userPopulateConfig = require("../utils/userPopulate");
const notificationPopulateConfig = require("../utils/notificationPopulate");
const isAdmin = async (req, res, next) => {
    try {
        const { contactiId } = req.body;
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const contact = await Contact.findById(contactiId);
        if (!contact) {
            return res.status(404).json({ message: "Contact not found" });
        }
        if (contact.admins.includes(reqUser._id)) {
            return next();
        }
        return res.status(400).json({ message: "You are not admin" });
    } catch (error) {
        console.log(error);
        return res.status(500).json({ message: "Internal server error" });
    }
}
router.post("/channel", checkAuth, async (req, res) => {
    try {
        const { id } = req.body;
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const contact = await Contact.findById(id);
        if (!contact) {
            return res.status(404).json({ message: "Contact not found" });
        }
        if (contact.contactType === "channel") {
            if (contact.requiresApproval) {
                const isAlreadyRequested = await Notification.findOne({
                    groupId: contact._id,
                    userId: reqUser._id,
                    status: "pending",
                });
                if (isAlreadyRequested) {
                    return res.status(409).json({ message: "You have already requested to join this channel" });
                }
                const notification = await Notification.create({
                    groupId: contact._id,
                    userId: reqUser._id,
                    status: "pending",
                });
                await notification.populate(notificationPopulateConfig);
                const adminsIds = contact.admins.map(admin => admin._id || admin);


                await User.updateMany({ _id: { $in: adminsIds } }, {
                    $addToSet: { notifiaction: notification._id },
                });
                const io = req.app.get("io");
                adminsIds.forEach(async (adminId) => {
                    const admin = await User.findById(adminId);
                    io.to(admin.fireBaseId).emit("notification", notification);
                });
                return res.status(202).json({ message: "Request sent to admin" });
            }
            const isBlocked = contact.removedMembers.includes(reqUser._id);
            if (isBlocked) {
                return res.status(400).json({ message: "You are blocked from this channel" });
            }
            const upChanel = await Contact.findByIdAndUpdate(id, {
                $addToSet: { members: { _id: reqUser._id, unread: 0 } },
            }, { new: true }).populate(channelPopulateConfig);
            await User.findByIdAndUpdate(reqUser._id, {
                $addToSet: { contacts: contact._id },
            });
            const io = req.app.get("io");
            io.to(reqUser.fireBaseId).emit("contactAdded", upChanel);
            const newMessage = await Chat.create({
                chatType: "label",
                forContact: contact._id,
                recievers: upChanel.members.map((m) => m._id._id || m._id),
                seenBy: [reqUser._id],
                delivered: false,
                systemMessage: {
                    type: "channelJoinedByLink",
                    creatorId: reqUser._id,
                    memberId: reqUser._id,
                },
            });
            await newMessage.populate({
                path: "sender systemMessage.creatorId systemMessage.memberId",
                select: "name lastName username profile fireBaseId",
            });
            const latestChannel = await Contact
                .findByIdAndUpdate(upChanel._id, {
                    lastMessageTime: newMessage.time,
                    lastMessage: newMessage._id,
                }, { new: true })
                .populate(channelPopulateConfig);
            const memberFirebaseIds = latestChannel.members.map((m) => m._id.fireBaseId)
            memberFirebaseIds.forEach(async (firebaseId) => {
                const UserData = await User.findOne({
                    fireBaseId: firebaseId,
                }).populate(userPopulateConfig);

                io.to(firebaseId).emit("userUpdated", UserData);
                io.to(firebaseId).emit("receiveMessage", newMessage, {
                    id: latestChannel._id,
                });
            });
            return res.status(200).json({ message: "Joined channel successfully" });
        }
        return res.status(400).json({ message: "Invalid contact type" });
    } catch (error) {
        console.log(error);
        return res.status(500).json({ message: "Internal server error" });
    }
});
router.post("/group", checkAuth, async (req, res) => {
    try {
        const { id } = req.body;
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const contact = await Contact.findById(id);
        if (!contact) {
            return res.status(404).json({ message: "Contact not found" });
        }
        if (contact.contactType === "group") {
            if (contact.requiresApproval) {
                const isAlreadyRequested = await Notification.findOne({
                    groupId: contact._id,
                    userId: reqUser._id,
                    status: "pending",
                }).populate(notificationPopulateConfig);
                if (isAlreadyRequested) {
                    return res.status(409).json({ message: "You have already requested to join this group" });
                }
                const notification = await Notification.create({
                    groupId: contact._id,
                    userId: reqUser._id,
                    status: "pending",
                });
                await notification.populate(notificationPopulateConfig);
                const adminsIds = contact.admins.map(admin => admin._id || admin);
                await User.updateMany({ _id: { $in: adminsIds } }, {
                    $addToSet: { notifiaction: notification._id },
                });
                const io = req.app.get("io");
                adminsIds.forEach(async (adminId) => {
                    const admin = await User.findById(adminId);
                    io.to(admin.fireBaseId).emit("notification", notification);
                });
                return res.status(202).json({ message: "Request sent to admin" });
            }
            const isBlocked = contact.removedMembers.includes(reqUser._id);
            if (isBlocked) {
                return res.status(400).json({ message: "You are blocked from this group" });
            }
            const upGroup = await Contact.findByIdAndUpdate(id, {
                $addToSet: { members: { _id: reqUser._id, unread: 0 } },
            }, { new: true }).populate(channelPopulateConfig);
            await User.findByIdAndUpdate(reqUser._id, {
                $addToSet: { contacts: contact._id },
            });
            const io = req.app.get("io");
            io.to(reqUser.fireBaseId).emit("contactAdded", upGroup);
            const newMessage = await Chat.create({
                chatType: "label",
                forContact: contact._id,
                recievers: upGroup.members.map((m) => m._id._id || m._id),
                seenBy: [reqUser._id],
                delivered: false,
                systemMessage: {
                    type: "groupJoinedByLink",
                    creatorId: reqUser._id,
                    memberId: new mongoose.Types.ObjectId(reqUser._id),
                },
            });
            await newMessage.populate({
                path: "sender systemMessage.creatorId systemMessage.memberId",
                select: "name lastName username profile fireBaseId",
            });
            const latestChannel = await Contact
                .findByIdAndUpdate(upGroup._id, {
                    lastMessageTime: newMessage.time,
                    lastMessage: newMessage._id,
                }, { new: true })
                .populate(channelPopulateConfig);
            const memberFirebaseIds = latestChannel.members.map((m) => m._id.fireBaseId)
            memberFirebaseIds.forEach(async (firebaseId) => {
                const UserData = await User.findOne({
                    fireBaseId: firebaseId,
                }).populate(userPopulateConfig);

                io.to(firebaseId).emit("userUpdated", UserData);
                io.to(firebaseId).emit("receiveMessage", newMessage, {
                    id: latestChannel._id,
                });
            });
            return res.status(200).json({ message: "Joined group successfully" });
        }
        return res.status(400).json({ message: "Invalid contact type" });
    } catch (error) {
        console.log(error);
        return res.status(500).json({ message: "Internal server error" });
    }
});
router.post("/approve", checkAuth, isAdmin, async (req, res) => {
    try {
        const { contactiId, notifiactionId } = req.body;
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const contact = await Contact.findById(contactiId);
        if (!contact) {
            return res.status(404).json({ message: "Contact not found" });
        }
        const notification = await Notification.findById(notifiactionId);
        if (!notification) {
            return res.status(404).json({ message: "Notification not found" });
        }
        const user = await User.findById(notification.userId);
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }
        if (contact.contactType === "group") {
            const isBlocked = contact.removedMembers.includes(user._id);
            if (isBlocked) {
                return res.status(400).json({ message: "User is blocked from this group" });
            }
            const upGroup = await Contact.findByIdAndUpdate(contact._id, {
                $addToSet: { members: { _id: user._id, unread: 0 } },
            }, { new: true }).populate(channelPopulateConfig);
            await User.findByIdAndUpdate(user._id, {
                $addToSet: { contacts: contact._id },
            });
            const io = req.app.get("io");
            io.to(user.fireBaseId).emit("contactAdded", upGroup);
            const upNotification = await Notification.findByIdAndUpdate(notifiactionId, {
                status: "approved",
            }, { new: true }).populate(notificationPopulateConfig);
            io.to(reqUser.fireBaseId).emit("notificationUpdated", upNotification);
            io.to(reqUser.fireBaseId).emit("contactUpdated", upGroup);
            const newMessage = await Chat.create({
                chatType: "label",
                forContact: contact._id,
                recievers: upGroup.members.map((m) => m._id._id || m._id),
                seenBy: [reqUser._id],
                delivered: false,
                systemMessage: {
                    type: "groupJoinedByLink",
                    creatorId: reqUser._id,
                    memberId: user._id,
                },
            });
            await newMessage.populate({
                path: "sender systemMessage.creatorId systemMessage.memberId",
                select: "name lastName username profile fireBaseId",
            });
            const latestGroup = await Contact
                .findByIdAndUpdate(upGroup._id, {
                    lastMessageTime: newMessage.time,
                    lastMessage: newMessage._id,
                }, { new: true })
                .populate(channelPopulateConfig);
            const memberFirebaseIds = latestGroup.members.map((m) => m._id.fireBaseId)
            memberFirebaseIds.forEach(async (firebaseId) => {
                const UserData = await User.findOne({
                    fireBaseId: firebaseId,
                }).populate(userPopulateConfig);

                io.to(firebaseId).emit("userUpdated", UserData);
                io.to(firebaseId).emit("receiveMessage", newMessage, {
                    id: latestGroup._id,
                });
            });
            return res.status(200).json({ message: "Approved successfully" });
        }
        if (contact.contactType === "channel") {
            const isBlocked = contact.removedMembers.includes(user._id);
            if (isBlocked) {
                return res.status(400).json({ message: "User is blocked from this channel" });
            }
            const upChannel = await Contact.findByIdAndUpdate(contact._id, {
                $addToSet: { members: { _id: user._id, unread: 0 } },
            }, { new: true }).populate(channelPopulateConfig);
            await User.findByIdAndUpdate(user._id, {
                $addToSet: { contacts: contact._id },
            });
            const io = req.app.get("io");
            io.to(user.fireBaseId).emit("contactAdded", upChannel);
            const upNotification = await Notification.findByIdAndUpdate(notifiactionId, {
                status: "approved",
            }, { new: true }).populate(notificationPopulateConfig);
            io.to(reqUser.fireBaseId).emit("notificationUpdated", upNotification);
            io.to(reqUser.fireBaseId).emit("contactUpdated", upChannel);
            const newMessage = await Chat.create({
                chatType: "label",
                forContact: contact._id,
                recievers: upChannel.members.map((m) => m._id._id || m._id),
                seenBy: [reqUser._id],
                delivered: false,
                systemMessage: {
                    type: "channelJoinedByLink",
                    creatorId: reqUser._id,
                    memberId: user._id,
                },
            });
            await newMessage.populate({
                path: "sender systemMessage.creatorId systemMessage.memberId",
                select: "name lastName username profile fireBaseId",
            });
            const latestChannel = await Contact
                .findByIdAndUpdate(upChannel._id, {
                    lastMessageTime: newMessage.time,
                    lastMessage: newMessage._id,
                }, { new: true })
                .populate(channelPopulateConfig);
            const memberFirebaseIds = latestChannel.members.map((m) => m._id.fireBaseId)
            memberFirebaseIds.forEach(async (firebaseId) => {
                const UserData = await User.findOne({
                    fireBaseId: firebaseId,
                }).populate(userPopulateConfig);

                io.to(firebaseId).emit("userUpdated", UserData);
                io.to(firebaseId).emit("receiveMessage", newMessage, {
                    id: latestChannel._id,
                });
            });
            return res.status(200).json({ message: "Approved successfully" });
        }
        return res.status(400).json({ message: "Invalid contact type" });
    } catch (error) {
        console.log(error);
        return res.status(500).json({ message: "Internal server error" });
    }
});
router.post("/decline", checkAuth, isAdmin, async (req, res) => {
    try {
        const { contactiId, notifiactionId } = req.body;
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const contact = await Contact.findById(contactiId);
        if (!contact) {
            return res.status(404).json({ message: "Contact not found" });
        }
        const notification = await Notification.findById(notifiactionId);
        if (!notification) {
            return res.status(404).json({ message: "Notification not found" });
        }
        const io = req.app.get("io");


        const upNotification = await Notification.findByIdAndUpdate(notifiactionId, {
            status: "rejected",
        }, { new: true }).populate(notificationPopulateConfig);
        io.to(reqUser.fireBaseId).emit("notificationUpdated", upNotification);
        return res.status(200).json({ message: "Declined successfully" });
    } catch (error) {
        console.log(error);
        return res.status(500).json({ message: "Internal server error" });
    }
});
router.post("/remove", checkAuth, isAdmin, async (req, res) => {
    try {
        const { contactiId, notifiactionId } = req.body;
        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const contact = await Contact.findById(contactiId);
        if (!contact) {
            return res.status(404).json({ message: "Contact not found" });
        }
        const notification = await Notification.findById(notifiactionId);
        if (!notification) {
            return res.status(404).json({ message: "Notification not found" });
        }
        const io = req.app.get("io");


        await Notification.findByIdAndDelete(notification._id);
        const adminIds = contact.admins;
        for (const adminId of adminIds) {
            const user = await User.findByIdAndUpdate(adminId, {
                $pull: {
                    notifiaction: notification._id
                }
            }, { new: true }).populate(userPopulateConfig);
            io.to(user.fireBaseId).emit("notificationDeleted", notification._id);
            io.to(user.fireBaseId).emit("userUpdated", user);
        }
        return res.status(200).json({ message: "Deleted successfully" });
    } catch (error) {
        console.log(error);
        return res.status(500).json({ message: "Internal server error" });
    }
});
router.post("/change-approval", checkAuth, isAdmin, async (req, res) => {
    try {
        const { contactiId, value } = req.body;
        if (typeof value !== 'boolean') {
            return res.status(400).json({ success: false, message: "Invalid value" });
        }


        const reqUser = await User.findOne({ fireBaseId: req.user.uid });
        const contact = await Contact.findById(contactiId);
        if (!contact) {
            return res.status(404).json({ message: "Contact not found" });
        }
        const io = req.app.get("io");
        if (contact.contactType === "person") {
            return res.status(200).json({ success: false, message: "Contact type is person" });
        }

        const updatedContact = await Contact.findByIdAndUpdate(contact._id, {
            requiresApproval: value,
        }, { new: true }).populate(channelPopulateConfig);
        const members = updatedContact.members.filter(member => member._id !== reqUser._id || member._id._id !== reqUser._id);
        if (updatedContact.contactType === "group") {
            io.to(reqUser.fireBaseId).emit("groupUpdated", updatedContact);
        }
        if (updatedContact.contactType === "channel") {
            io.to(reqUser.fireBaseId).emit("channelUpdated", updatedContact);
        }


        for (const member of members) {


            if (updatedContact.contactType === "group") {
                io.to(member._id.fireBaseId).emit("groupUpdated", updatedContact);
            }
            if (updatedContact.contactType === "channel") {
                io.to(member._id.fireBaseId).emit("channelUpdated", updatedContact);
            }
        }
        return res.status(200).json({ success: true, data: updatedContact });
    } catch (error) {
        console.log(error);
        return res.status(500).json({ success: false, message: "Internal server error" });
    }
});
module.exports = router;