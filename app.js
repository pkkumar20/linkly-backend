require("dotenv").config();
const express = require("express");
const admin = require("firebase-admin");
const { Server } = require("socket.io");
const http = require("http");
const app = express();
const server = http.createServer(app);
const serviceAccount = require("./service.json");
const mongoose = require("mongoose");
const User = require("./models/user");
const FileUpload = require("./middlewares/CloudinaryImageUpload");
const checkisOwnerOrAdmin = require("./middlewares/isOwnerOrAdmin");
const checkisOwner = require("./middlewares/isOwner");
const isChangeAllowed = require("./middlewares/isChangeAllowed");
const multer = require("multer");
const user = require("./models/user");
const contact = require("./models/contact");
const chat = require("./models/chat");
const generateUniqueUsername = require("./middlewares/username");
const chanelRoutes = require('./routes/chanel');
const blockRoutes = require('./routes/block');
const checkAuth = require('./middlewares/checkAuth');
const cors = require("cors");
const { log, group } = require("console");

const userPopulateConfig = require("./utils/userPopulate");
const groupPopulateConfig = require("./utils/groupPopulated");
const chatPopulateConfig = require("./utils/chatPopulate");

app.use(express.json());
app.use(cors({ origin: "*" })); // Adjust as needed
function getFirstLastInitials(input) {
  if (!input || input.trim() === "") return "";

  const words = input.trim().split(/\s+/);

  // Create a segmenter that splits strings by visual "graphemes" (what you actually see)
  const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

  // Helper function to safely grab the first visual character of a word
  const getFirstVisualChar = (word) => {
    const segments = Array.from(segmenter.segment(word));
    return segments[0]?.segment || "";
  };

  // Single word
  if (words.length === 1) {
    return getFirstVisualChar(words[0]).toUpperCase();
  }

  // Multiple words
  const first = getFirstVisualChar(words[0]).toUpperCase();
  const last = getFirstVisualChar(words[words.length - 1]).toUpperCase();

  return first + last;
}

// const cloudinary = require("cloudinary").v2;
// const streamifier = require("streamifier");
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});
const upload = multer();
mongoose
  .connect(process.env.MONGO_URI)
  .then(() => console.log("mongodb connected"))
  .catch((err) => console.log(err));
app.get("/", async (req, res) => {
  const user = await User.findById("6a2c0bc76c324bd98ab74e87");
  res.send({
    message: "Access granted ✅",
    // uid: req.user.uid,
    // email: req.user.email || "No email",
    // phone: req.user.phone_number || "No phone",
    data: user
  });
});
const io = new Server(server, {
  cors: {
    origin: "*", // adjust to your frontend URL in production
    methods: ["GET", "POST"],
  },
});
app.set('io', io);

const onlineUsers = new Map();
app.set('onlineUsers', onlineUsers);

io.use(async (socket, next) => {
  const token = socket.handshake.auth.token;
  const userId = socket.handshake.auth.user.uid;

  if (!token) {
    return next(new Error("No token provided"));
  }

  try {
    const decodedToken = await admin.auth().verifyIdToken(token);
    socket.user = decodedToken;
    socket.userId = userId;
    socket.join(userId);
    // ✅ ADD onlineUsers AFTER auth success (was too early)
    onlineUsers.set(userId, socket.id);

    const userFireBaseId = userId; // Same as uid
    const user = await User.findOne({ fireBaseId: userFireBaseId });
    // io.emit("userStatusUpdate");
    // if (!user) {
    //   return next(new Error("User not found"));
    // }

    // ✅ 1. Cache contacts FIRST (avoid async hell)

    // ✅ 3. TARGETED emit - only to online members in SAME contacts
    // for (const memberFirebaseId of [...new Set(allMemberFirebaseIds)]) {
    //   const targetSocketId = onlineUsers.get(memberFirebaseId);
    //   if (targetSocketId && targetSocketId !== socket.id) {
    //     io.to(targetSocketId).emit("StatusUpdated", {
    //       userId: user._id.toString(),
    //       fireBaseId: userFireBaseId,
    //       isOnline: true,
    //     });
    //   }
    // }

    next(); // ✅ MOVE next() HERE - before disconnect
  } catch (error) {
    console.error("Auth error:", error);
    next(new Error("Invalid token"));
  }
});

io.on("connection", async (socket) => {
  try {


    const userId = socket.handshake.auth.user.uid;
    const user = await User.findOne({ fireBaseId: userId });

    user.isOnline = true;

    await user.save();
    const contacts = await contact.find({
      _id: { $in: user.contacts },
    });
    // ✅ 2. Get ALL online users in these contacts ONCE
    const allMemberIds = [];
    contacts.forEach((contact) => {
      contact.members.forEach((member) => {
        if (member._id && member._id.toString() !== user._id.toString()) {
          // Get FirebaseId for each member (you need this mapping)
          allMemberIds.push(member._id);
        }
      });
    });
    // ✅ Remove duplicates (preserves ObjectId type)
    const uniqueIds = [...new Set(allMemberIds.map((id) => id.toString()))].map(
      (id) => new mongoose.Types.ObjectId(id),
    );

    const users = await User.find({ _id: { $in: uniqueIds } }).populate(userPopulateConfig);
    for (const updater of users) {
      const socketId = onlineUsers.get(updater.fireBaseId);

      io.to(updater.fireBaseId).emit("userStatusUpdate", { data: updater });
    }
    const undeliveredMessages = await chat.find({
      recievers: user._id,
      delivered: false,
    });
    undeliveredMessages.forEach(async (msg) => {
      try {
        socket.emit("receiveMessage", msg);

        msg.delivered = true;
        await msg.save();
      } catch (error) {
        console.log("Error in undeliveredMessages:", error);
      }
    });


    socket.on("addIdToSeenBy", async (data) => {
      try {
        if (!data?.chatId || !mongoose.Types.ObjectId.isValid(data.chatId)) {
          return;
        }
        const Chat = await chat
          .findByIdAndUpdate(
            data.chatId,
            { $addToSet: { seenBy: data.userId } }, // addToSet avoids duplicates
            { new: true },
          )
          .populate(
            chatPopulateConfig);

        if (!Chat) return;

        const chatSender = await User.findById(Chat.sender);
        if (chatSender?.fireBaseId) {
          io.to(chatSender.fireBaseId).emit("messageUp", Chat, {
            id: Chat.forContact,
          });
        }
      } catch (error) {
        console.log(error);
      }
    });
    socket.on("removeUnread", async (data) => {


      try {
        const memberId = new mongoose.Types.ObjectId(data.memberId);
        await contact.findByIdAndUpdate(data.cntId, {
          $set: {
            "members.$[elem].unread": 0,
          },
        }, {
          arrayFilters: [{ "elem._id": memberId }],
          new: true,
        });

        const UpUser = await User.findById(user._id).populate(userPopulateConfig);
        io.to(UpUser.fireBaseId).emit("userUpdated", UpUser);
      } catch (error) {
        console.log("errr in rud", error);
      }
    });
    socket.on("markAllAsRead", async (data) => {


      try {
        const memberId = new mongoose.Types.ObjectId(data.memberId);

        // Find messages that don't have memberId in seenBy yet
        const unreadChats = await chat.find({
          forContact: data.cntId,
          seenBy: { $ne: memberId }
        });

        // Update seenBy and delivered fields
        await chat.updateMany(
          { forContact: data.cntId, seenBy: { $ne: memberId } },
          { $addToSet: { seenBy: memberId }, $set: { delivered: true } }
        );

        // Reset unread count for this user
        const upContact = await contact.findByIdAndUpdate(
          data.cntId,
          {
            $set: {
              "members.$[elem].unread": 0,
            },
          },
          {
            arrayFilters: [{ "elem._id": memberId }],
            new: true,
          }
        ).populate(groupPopulateConfig);

        // Update the current user's state
        const UpUser = await User.findById(user._id).populate(userPopulateConfig);
        io.to(UpUser.fireBaseId).emit("userUpdated", UpUser);

        // Update other members' states
        if (upContact && upContact.members) {
          const otherMembers = upContact.members.filter(
            (m) => m._id && m._id._id.toString() !== user._id.toString()
          );

          for (const m of otherMembers) {
            const memberUser = await User.findById(m._id._id).populate(userPopulateConfig);
            if (memberUser) {
              io.to(memberUser.fireBaseId).emit("userUpdated", memberUser);
            }
          }

          // Emit all updated messages using messageUp
          if (unreadChats.length > 0) {
            const unreadIds = unreadChats.map(c => c._id);
            const populatedChats = await chat.find({ _id: { $in: unreadIds } }).populate(
              chatPopulateConfig);

            const memberFirebaseIds = upContact.members
              .filter((m) => m._id && m._id.fireBaseId)
              .map((m) => m._id.fireBaseId);

            for (const chatItem of populatedChats) {
              memberFirebaseIds.forEach((firebaseId) => {
                io.to(firebaseId).emit("messageUp", chatItem, {
                  id: chatItem.forContact,
                });
              });
            }
          }
        }
      } catch (error) {
        console.log("errr in rud", error);
      }
    });
    socket.on("sendMessegeInGoup", async (data) => {
      try {
        const sender = await User.findOne({ fireBaseId: userId }).populate(userPopulateConfig);
        const Contact = await contact.findById(data.contactId);
        // Extract member _id's
        const memberIds = Contact.members.map((member) => member._id);
        const idToRemove = sender._id;

        const updatedMemberIds = memberIds.filter((id) => !id.equals(idToRemove));
        // Find all users
        const recievers = await User.find({
          _id: { $in: updatedMemberIds },
        }).populate(userPopulateConfig);
        const newMessage = await chat.create({
          sender: data.sender,
          content: data.content,
          delivered: false,
          recievers: updatedMemberIds,
          forContact: Contact._id,
          chatType: data.replyDetails ? "reply" : "person",
          ...(data.replyDetails && { replyDetails: data.replyDetails }),
        });
        newMessage.seenBy.push(sender._id);
        await newMessage.populate({
          path: "sender systemMessage.creatorId systemMessage.memberId replyDetails.repliedMessage",
          select: "name lastName username profile fireBaseId chatType content text images videos documents sender",
        });
        Contact.lastMessage = newMessage._id;
        Contact.lastMessageTime = newMessage.createdAt;
        await Contact.save();
        const updated = await contact.findByIdAndUpdate(
          Contact._id,
          {
            $inc: {
              "members.$[m].unread": 1,
            },
          },
          {
            arrayFilters: [
              {
                "m._id": { $in: updatedMemberIds },
                "m._id": { $ne: sender._id },
              },
            ],
            new: true,
          },
        );
        const senderSocketId = onlineUsers.get(userId);
        const latestSender = await User.findById(sender._id).populate(userPopulateConfig);
        await newMessage.populate({
          path: "sender systemMessage.creatorId systemMessage.memberId replyDetails.repliedMessage",
          select: "name lastName username profile fireBaseId chatType content text images videos documents sender",
        });
        const mesage = await chat.findById(newMessage._id).populate({
          path: "sender systemMessage.creatorId systemMessage.memberId replyDetails.repliedMessage",
          select: "name lastName username profile fireBaseId chatType content text images videos documents sender",
        });
        io.to(userId).emit("messageCreted", mesage, {
          id: Contact._id,
        });
        io.to(userId).emit("userUpdated", latestSender);

        // Example: receivers = [{ fireBaseId: 'a' }, { fireBaseId: 'b' }, ...]
        for (const receiver of recievers) {
          const receiverSocketId = onlineUsers.get(receiver.fireBaseId);
          const latestRec = await User.findById(receiver._id).populate(userPopulateConfig);

          io.to(receiver.fireBaseId).emit("userUpdated", latestRec);
          io.to(receiver.fireBaseId).emit("groupUpdated", updated);

          io.to(receiver.fireBaseId).emit("receiveMessage", mesage, {
            id: Contact._id,
          });

        }

        // After sending to all, mark message delivered once
        newMessage.delivered = true;
        await newMessage.save();
      } catch (error) {
        console.log(error);
      }
    });
    socket.on("sendMessegeInChanel", async (data) => {
      await sendMessageInChannel(socket, io, onlineUsers, userId, data);
    });
    socket.on("disconnect", async () => {
      try {

        onlineUsers.delete(userId);
        user.lastSeen = Date.now();
        user.isOnline = false;
        await user.save();
        const contacts = await contact.find({
          _id: { $in: user.contacts },
        });

        // ✅ 2. Get ALL online users in these contacts ONCE
        const allMemberIds = [];
        contacts.forEach((contact) => {
          contact.members.forEach((member) => {
            if (member._id && member._id.toString() !== user._id.toString()) {
              // Get FirebaseId for each member (you need this mapping)
              allMemberIds.push(member._id);
            }
          });
        });
        // ✅ Remove duplicates (preserves ObjectId type)
        const uniqueIds = [...new Set(allMemberIds.map((id) => id.toString()))].map(
          (id) => new mongoose.Types.ObjectId(id),
        );

        const users = await User.find({ _id: { $in: uniqueIds } }).populate(userPopulateConfig);
        for (const updater of users) {
          const socketId = onlineUsers.get(updater.fireBaseId);

          io.to(updater.fireBaseId).emit("userStatusUpdate", { data: updater });
        }
      } catch (error) {
        console.log("Error in disconnect:", error);
      }
    });
  } catch (error) {
    console.log("error in socket  connection", error);

  }


});
app.use('/chanel', chanelRoutes);
app.use("/person", blockRoutes);
const chatRoutes = require("./routes/chat");
const inviteRoutes = require("./routes/invite");
app.use('/chat', chatRoutes);
app.use('/invite', inviteRoutes);
app.get("/1", async (req, res) => {
  // Make sure your .findById() calls the correct model ("User" not "user")
  const user = await User.findById("68e7c217704c601a43541a42").populate(userPopulateConfig);
  // Example change to nickname
  user.contacts[0].nickName = "Ram";
  user.contacts[0].nickLastName = "singh";
  await user.save();

  res.json({ data: user });
});

app.get("/isProfileSeted", checkAuth, async (req, res) => {
  try {


    const uid = req.user.uid;
    let user = await User.findOne({ fireBaseId: uid }).populate(
      userPopulateConfig);

    if (user) {
      // User exists, return profile status
      return res
        .status(200)
        .json({ profileSet: user.isProfileVerified, user: user });
    }
    // User does not exist, create new one
    user = new User({
      username: await generateUniqueUsername(req.user.phone_number),
      fireBaseId: uid,
      phone: req.user.phone_number,
      isProfileVerified: false, // Set default if your schema requires
      isOnline: true,
      lastSeen: Date.now(),
    });

    await user.save();
    const createdUser = await User.findById(user._id).populate(userPopulateConfig);
    return res
      .status(200)
      .json({ profileSet: createdUser.isProfileVerified, user: createdUser });
  } catch (error) {
    console.error("Error in /isProfileSeted:", error);
    return res.status(500).json({ message: "Server error" });
  }
});
app.get("/recentChats", checkAuth, async (req, res) => {
  try {
    const uid = req.user.uid;

    // Check if user exists
    const user = await User.findOne({ fireBaseId: uid });

    if (!user) {
      // User exists, return profile status
      return res.status(404).json({ mesage: "No use found", success: false });
    }
    // User does not exist, create new one

    const contactsIds = user.contacts;
    // ✅ AGGREGATION: 100 latest per forContact
    const recentMessages = await chat.aggregate([
      // ✅ 1. LOOKUP sender FIRST (populate User)
      {
        $lookup: {
          from: "users",
          localField: "sender",
          foreignField: "_id",
          as: "senderData",
          pipeline: [
            {
              $project: {
                name: 1,
                lastName: 1,
                username: 1,
                profile: 1,
                _id: 1,
                phone: 1,
              },
            },
          ],
        },
      },
      // ✅ 2. Replace sender array → single object
      {
        $addFields: {
          sender: { $arrayElemAt: ["$senderData", 0] },
        },
      },

      // ✅ 3. LOOKUP systemMessage.creatorId
      {
        $lookup: {
          from: "users",
          localField: "systemMessage.creatorId",
          foreignField: "_id",
          as: "systemMessage.creatorData",
          pipeline: [
            {
              $project: {
                name: 1,
                lastName: 1,
                username: 1,
                profile: 1,
                _id: 1,
                phone: 1,
              },
            },
          ],
        },
      },

      // ✅ 4. LOOKUP systemMessage.memberId
      {
        $lookup: {
          from: "users",
          localField: "systemMessage.memberId",
          foreignField: "_id",
          as: "systemMessage.memberData",
          pipeline: [
            {
              $project: {
                name: 1,
                lastName: 1,
                username: 1,
                profile: 1,
                _id: 1,
                phone: 1,
              },
            },
          ],
        },
      },

      // ✅ 5. Replace creatorId/memberId arrays → single objects
      {
        $addFields: {
          "systemMessage.creatorId": {
            $arrayElemAt: ["$systemMessage.creatorData", 0],
          },
          "systemMessage.memberId": {
            $arrayElemAt: ["$systemMessage.memberData", 0],
          },
        },
      },

      // ✅ 5.1 LOOKUP ForwardedDetails.forwardedFrom
      {
        $lookup: {
          from: "users",
          localField: "ForwardedDetails.forwardedFrom",
          foreignField: "_id",
          as: "ForwardedDetails.forwardData",
          pipeline: [
            {
              $project: {
                name: 1,
                lastName: 1,
                username: 1,
                profile: 1,
                _id: 1,
                phone: 1,
              },
            },
          ],
        },
      },
      // ✅ 5.2 Replace forwardedFrom array
      {
        $addFields: {
          "ForwardedDetails.forwardedFrom": {
            $arrayElemAt: ["$ForwardedDetails.forwardData", 0],
          },
        },
      },

      // ✅ 5.3 LOOKUP replyDetails.repliedMessage
      {
        $lookup: {
          from: "chats",
          localField: "replyDetails.repliedMessage",
          foreignField: "_id",
          as: "replyDetails.replyData",
        },
      },
      // ✅ 5.4 Replace repliedMessage array
      {
        $addFields: {
          "replyDetails.repliedMessage": {
            $arrayElemAt: ["$replyDetails.replyData", 0],
          },
        },
      },

      // ✅ 5.5 LOOKUP sender inside repliedMessage
      {
        $lookup: {
          from: "users",
          localField: "replyDetails.repliedMessage.sender",
          foreignField: "_id",
          as: "replyDetails.repliedMessage.senderData",
          pipeline: [
            {
              $project: {
                name: 1,
                lastName: 1,
                profile: 1,
                _id: 1,
              },
            },
          ],
        },
      },
      // ✅ 5.6 Replace sender inside repliedMessage
      {
        $addFields: {
          "replyDetails.repliedMessage.sender": {
            $arrayElemAt: ["$replyDetails.repliedMessage.senderData", 0],
          },
        },
      },

      // ✅ 5.7 LOOKUP reactions.user
      {
        $lookup: {
          from: "users",
          localField: "reactions.user",
          foreignField: "_id",
          as: "reactionUsersData",
          pipeline: [
            {
              $project: {
                name: 1,
                lastName: 1,
                profile: 1,
                fireBaseId: 1,
                _id: 1,
              },
            },
          ],
        },
      },
      // ✅ 5.8 Replace reactions array with populated users
      {
        $addFields: {
          reactions: {
            $map: {
              input: { $ifNull: ["$reactions", []] },
              as: "reaction",
              in: {
                reaction: "$$reaction.reaction",
                _id: "$$reaction._id",
                user: {
                  $arrayElemAt: [
                    {
                      $filter: {
                        input: "$reactionUsersData",
                        as: "u",
                        cond: { $eq: ["$$u._id", "$$reaction.user"] }
                      }
                    },
                    0
                  ]
                }
              }
            }
          }
        }
      },

      // ✅ 5.8a LOOKUP contactDetails.Id
      {
        $lookup: {
          from: "users",
          localField: "contactDetails.Id",
          foreignField: "_id",
          as: "contactDetailsIdData",
          pipeline: [
            {
              $project: {
                name: 1,
                lastName: 1,
                profile: 1,
                phone: 1,
                fireBaseId: 1,
                _id: 1,
              },
            },
          ],
        },
      },
      // ✅ 5.8b Replace contactDetails.Id array -> single object
      {
        $addFields: {
          "contactDetails.Id": {
            $arrayElemAt: ["$contactDetailsIdData", 0],
          },
        },
      },

      // ✅ 5.9 Remove temporary aggregation lookup arrays
      {
        $project: {
          "senderData": 0,
          "systemMessage.creatorData": 0,
          "systemMessage.memberData": 0,
          "ForwardedDetails.forwardData": 0,
          "replyDetails.replyData": 0,
          "replyDetails.repliedMessage.senderData": 0,
          "reactionUsersData": 0,
          "contactDetailsIdData": 0
        }
      },

      // 6. Filter by your contacts (MOVED DOWN after lookups)
      {
        $match: {
          forContact: {
            $in: contactsIds.map((id) => new mongoose.Types.ObjectId(id)),
          },
        },
      },

      // 7. Sort DESC
      { $sort: { time: -1 } },

      // 8. Group
      {
        $group: {
          _id: "$forContact",
          latestMessages: { $push: "$$ROOT" }, // ✅ All fields populated!
          count: { $sum: 1 },
        },
      },

      // 9. Limit 100 per chat
      {
        $addFields: {
          latestMessages: { $slice: ["$latestMessages", 50] },
        },
      },

      // 10. Clean output
      {
        $project: {
          forContact: "$_id",
          messages: "$latestMessages",
          totalCount: "$count",
          _id: 0,
        },
      },

      // 11. Sort chats by newest
      { $sort: { "messages.0.time": -1 } },
    ]);

    return res.status(200).json({ success: true, chats: recentMessages });
  } catch (error) {
    console.error("Error in /recentChats:", error);
    return res.status(500).json({ message: "Server error" });
  }
});

app.get("/profile", checkAuth, async (req, res) => {
  try {
    const uid = req.user.uid;

    // Fetch user profile from MongoDB
    const profile = await User.findOne({ fireBaseId: uid }).populate(userPopulateConfig);

    if (!profile) {
      return res.status(200).json({ profileSet: false });
    }

    res.status(200).json({ user: profile });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Server error" });
  }
});
app.get("/profile/:id", async (req, res) => {
  try {
    const id = req.params.id;
    if (!id) {
      return res
        .status(404)
        .json({ success: false, mesage: "Please provide id" });
    }

    const userByUserName = await User.findOne({ username: id }).select(
      "profile username lastName name bio _id ",
    );
    if (!userByUserName) {
      return res.status(404).json({ success: false, mesage: "No User found" });
    }
    return res.status(200).json({ success: true, user: userByUserName });
  } catch (error) {
    console.log(error);
    return res
      .status(400)
      .json({ success: false, mesage: "Somthing went wrong" });
  }
});
app.get("/group/left-owned", checkAuth, async (req, res) => {
  try {
    const reqUser = await User.findOne({ fireBaseId: req.user.uid });
    if (!reqUser) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    const leftGroups = await contact.find({
      contactType: "group",
      owner: reqUser._id,
      _id: { $nin: reqUser.contacts }
    }).populate(groupPopulateConfig);

    res.status(200).json({ success: true, data: leftGroups });
  } catch (error) {
    console.error("Error fetching left-owned groups:", error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.get("/group/:id", async (req, res) => {
  try {
    const id = req.params.id;
    if (!id) {
      return res
        .status(404)
        .json({ success: false, mesage: "Please provide id" });
    }
    if (!mongoose.isValidObjectId(id)) {
      return res.status(404).json({ success: false, mesage: "No User found" });
    }
    const getContact = await contact.findById(id);
    if (!getContact) {
      return res.status(404).json({ success: false, mesage: "No User found" });
    }

    return res.status(200).json({ success: true, user: getContact });
  } catch (error) {
    console.log(error);
    return res
      .status(400)
      .json({ success: false, mesage: "Somthing went wrong" });
  }
});

app.post("/user/getChats", checkAuth, upload.none(), async (req, res) => {
  try {
    const currentUserFireBaseId = req.user.uid; // typically from auth middleware
    const contactId = req.body.contactId;
    const currentUser = await User.findOne({
      fireBaseId: currentUserFireBaseId,
    });
    const Contact = await contact.findById(contactId);
    if (!currentUser) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    currentUser.unread = 0;
    await currentUser.save();
    const messages = await chat
      .find({
        forContact: Contact._id,
      })
      .populate(chatPopulateConfig);
    res.status(200).json({ data: messages });
  } catch (error) {
    console.log(error);
  }
});
app.post("/user/getChatsGroup", checkAuth, upload.none(), async (req, res) => {
  try {
    const currentUserFireBaseId = req.user.uid; // typically from auth middleware
    const contactId = req.body.contactId;
    const Contact = await contact.findById(contactId);
    const currentUser = await User.findOne({
      fireBaseId: currentUserFireBaseId,
    });
    if (!currentUser) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    // const contactUser = await User.findById(contactUserId);
    // if (!contactUser) {
    //   return res
    //     .status(404)
    //     .json({ success: false, message: "User not found" });
    // }
    currentUser.unread = 0;
    await currentUser.save();
    const messages = await chat
      .find({
        forContact: Contact._id,
      })
      .populate(chatPopulateConfig);
    res.status(200).json({ data: messages });
  } catch (error) {
    console.log(error);
  }
});
app.post(
  "/profile",
  checkAuth,
  upload.single("file"),
  FileUpload,
  async (req, res) => {


    try {
      // ✅ Move ALL declarations AFTER middleware completes
      const dateObj = new Date(req.body.dob);

      // ✅ Define initials function immediately
      const getInitials = () => {
        if (req.body.lastName?.length > 0) {
          return (
            req.body.name[0].toUpperCase() + req.body.lastName[0].toUpperCase()
          );
        }
        return req.body.name[0].toUpperCase();
      };

      // ✅ Query user AFTER middleware (no TDZ)
      const userDoc = await user.findOne({ fireBaseId: req.user.uid });
      if (!userDoc) {
        return res.status(404).json({ message: "User not found" });
      }

      // ✅ Update basic fields
      userDoc.name = req.body.name;
      userDoc.lastName = req.body.lastName;
      userDoc.bio = req.body.bio;
      userDoc.isProfileVerified = true;
      userDoc.dob = dateObj;

      // ✅ Handle profile type logic
      const profileType = req.body.profileType;

      if (req.body.image !== undefined) {
        // Image uploaded
        userDoc.profile.imageUrl = req.body.image.url;
        userDoc.profile.initials = null;
        userDoc.profile.emoji = null;
        userDoc.profile.bgColor = null;
      } else if (profileType === "emoji") {
        // Emoji profile
        userDoc.profile.emoji = req.body.emoji;
        userDoc.profile.bgColor = req.body.color;
        userDoc.profile.imageUrl = null;
        userDoc.profile.initials = null;
      } else if (profileType === "initials") {
        // Initials profile
        userDoc.profile.emoji = null;
        userDoc.profile.bgColor = req.body.color;
        userDoc.profile.imageUrl = null;
        userDoc.profile.initials = getInitials();
      }

      userDoc.profile.type = profileType;

      // ✅ Save and respond
      const savedUser = await userDoc.save();

      return res.status(200).json({
        success: true,
        user: savedUser,
        profileSet: savedUser.isProfileVerified,
      });
    } catch (err) {
      console.error("❌ Profile update error:", err);
      return res.status(500).json({
        success: false,
        message: "Profile update failed",
      });
    }
  },
);

app.post(
  "/profile/update",
  checkAuth,
  upload.single("file"),
  FileUpload,
  async (req, res) => {
    const dateObj = new Date(req.body.dob);
    function initials() {
      if (req.body.lastName.length > 0) {
        let init =
          req.body.name[0].toUpperCase() + req.body.lastName[0].toUpperCase();
        return init;
      } else {
        let init = req.body.name[0].toUpperCase();
        return init;
      }
    }
    try {
      const data = req.body;
      const User = await user.findOne({ fireBaseId: req.user.uid });
      if (!User) {
        return res.status(404).json({ message: "User not found" });
      }
      User.name = data.name;
      User.lastName = data.lastName;
      User.bio = data.bio;
      User.profile.type = data.profileType;
      User.dob = dateObj;
      if (req.body.image !== undefined) {
        User.profile.imageUrl = req.body.image.url;
        User.profile.initials = null;
        User.profile.emoji = null;
        User.profile.bgColor = null;
      }
      if (data.profileType == "emoji") {
        User.profile.emoji = req.body.emoji;
        User.profile.bgColor = req.body.color;
        User.profile.imageUrl = null;
        User.profile.initials = null;
      }
      if (data.profileType == "initials") {
        User.profile.emoji = null;
        User.profile.bgColor = req.body.color;
        User.profile.imageUrl = null;
        User.profile.initials = initials();
      }
      await User.save();
      const newuser = await user.findById(User._id).populate(userPopulateConfig);
      return res.status(200).json({
        success: true,
        user: newuser,
      });
    } catch (err) {
      console.log(err);
    }
  },
);
app.post(
  "/user/addManyInGroupById",
  checkAuth,
  upload.none(),
  async (req, res) => {
    try {
      const groupId = req.body.groupId;
      const memberIds = req.body.memberIds;

      if (!groupId || !memberIds) {
        return res.status(400).json({
          success: false,
          message: "memberIds or groupId is missing",
        });
      }
      const findGroup = await contact.findById(groupId);
      const users = await user.find({ _id: { $in: memberIds } });
      const updateGroupOperations = memberIds.map((memberId) => ({
        updateOne: {
          filter: { _id: findGroup._id },
          update: {
            $pull: {
              removedMembers: new mongoose.Types.ObjectId(memberId),
            },
            $addToSet: {
              members: {
                _id: new mongoose.Types.ObjectId(memberId),
                unread: 0,
              },
            },
          },
        },
      }));

      await contact.bulkWrite(updateGroupOperations);
      const updateUsersOperations = memberIds.map((memberId) => ({
        updateOne: {
          filter: { _id: memberId },
          update: {
            $addToSet: {
              contacts: new mongoose.Types.ObjectId(findGroup._id),
            },
          },
        },
      }));

      await User.bulkWrite(updateUsersOperations);
      const upGroup = await contact.findById(findGroup._id).populate([
        {
          path: "members._id",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
        },
        {
          path: "admins",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        ,
        {
          path: "removedMembers",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        {
          path: "lastMessage",

          populate: [
            {
              path: "systemMessage.memberId", // Populate memberId ref

              select: "name lastName username profile fireBaseId",
            },
            {
              path: "systemMessage.creatorId", // Populate adderId/creatorId ref

              select: "name lastName username profile fireBaseId",
            },
          ],
        },
      ]);

      const upUser = await User.findOne({ fireBaseId: req.user.uid }).populate(userPopulateConfig);
      // Find newly added members (those in memberIds AND now in group.members)
      const newlyAddedIds = memberIds.filter((memberId) =>
        upGroup.members.some((m) => m._id._id.toString() === memberId),
      );

      // Bulk create system messages (one per new member)
      const newMessages = [];
      let latestMessageId = null;
      if (newlyAddedIds.length > 0) {
        for (const memberId of newlyAddedIds) {
          const newMessage = await chat.create({
            chatType: "label",
            forContact: upGroup._id,
            recievers: upGroup.members.map((m) => m._id._id || m._id), // Single receiver
            seenBy: [upUser._id], // Will be marked as seen by creator later if needed
            delivered: false,
            systemMessage: {
              type: "memberAdded",
              creatorId: upUser._id,
              memberId: new mongoose.Types.ObjectId(memberId),
            },
          });
          await newMessage.populate({
            path: "sender systemMessage.creatorId systemMessage.memberId",
            select: "name lastName username profile fireBaseId",
          });
          newMessages.push(newMessage);
          latestMessageId = newMessage._id;
        }
      }
      const upGroup2 = await contact
        .findByIdAndUpdate(upGroup._id, {
          lastMessageTime: Date.now(),
          lastMessage: latestMessageId,
        })
        .populate([
          {
            path: "members._id",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
          },
          {
            path: "admins",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline ",
          },
          ,
          {
            path: "removedMembers",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline ",
          },
          {
            path: "lastMessage",

            populate: [
              {
                path: "systemMessage.memberId", // Populate memberId ref

                select: "name lastName username profile fireBaseId",
              },
              {
                path: "systemMessage.creatorId", // Populate adderId/creatorId ref

                select: "name lastName username profile fireBaseId",
              },
            ],
          },
        ]);
      const memberFirebaseIds = upGroup.members.map((m) => m._id.fireBaseId);

      memberFirebaseIds.forEach(async (firebaseId) => {
        const UserData = await User.findOne({
          fireBaseId: firebaseId,
        }).populate(userPopulateConfig);

        io.to(firebaseId).emit("userUpdated", UserData);
        newMessages.forEach((newMessage) => {
          io.to(firebaseId).emit("receiveMessage", newMessage, {
            id: upGroup2._id,
          });
        });
      });
      return res.status(200).json({
        success: true,
        message: "Added sucessfully",
        user: upUser,
        contact: upGroup2,
      });
    } catch (error) {
      console.log(error);
    }
  },
);
app.post("/user/addInGroupById", checkAuth, upload.none(), async (req, res) => {
  try {
    const id = req.body.id;
    if (!id) {
      res.status(404).json({ success: false, mesage: "Please provide id" });
    }
    if (!mongoose.isValidObjectId(id)) {
      return res.status(404).json({ success: false, mesage: "No Group found" });
    }
    const curUser = await user.findOne({ fireBaseId: req.user.uid }).populate(userPopulateConfig);

    if (!curUser) {
      return res.status(404).json({ success: false, mesage: "No User found" });
    }
    const group = await contact.findById(id);
    if (!group) {
      return res.status(404).json({ success: false, mesage: "No Group found" });
    }
    const isBlocked = group.removedMembers.includes(curUser._id);
    if (isBlocked === true) {
      return res
        .status(423)
        .json({ success: false, mesage: "You are blocked by admin" });
    }
    const hasAlready = group.members.some(
      (m) => m._id.toString() === curUser._id.toString(),
    );
    if (hasAlready == true) {
      const findContact = await contact.findById(group._id).populate([
        {
          path: "members._id",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
        },
        {
          path: "admins",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        ,
        {
          path: "removedMembers",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        {
          path: "lastMessage",

          populate: [
            {
              path: "systemMessage.memberId", // Populate memberId ref

              select: "name lastName username profile fireBaseId",
            },
            {
              path: "systemMessage.creatorId", // Populate adderId/creatorId ref

              select: "name lastName username profile fireBaseId",
            },
          ],
        },
      ]);
      return res.status(201).json({
        success: true,
        message: "You already Joined the group",
        user: curUser,
        contact: findContact,
      });
    } else {
      await contact.findByIdAndUpdate(group._id, {
        $addToSet: { members: { _id: curUser._id, unread: 0 } },
      });

      await user.findByIdAndUpdate(curUser._id, {
        $addToSet: { contacts: group._id },
      });

      const upUser = await User.findById(curUser._id).populate(userPopulateConfig);
      const findContact = await contact.findById(group._id).populate([
        {
          path: "members._id",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
        },
        {
          path: "admins",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        ,
        {
          path: "removedMembers",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        {
          path: "lastMessage",

          populate: [
            {
              path: "systemMessage.memberId", // Populate memberId ref

              select: "name lastName username profile fireBaseId",
            },
            {
              path: "systemMessage.creatorId", // Populate adderId/creatorId ref

              select: "name lastName username profile fireBaseId",
            },
          ],
        },
      ]);
      io.to(upUser.fireBaseId).emit("contactAdded", findContact);
      return res.status(200).json({
        success: true,
        message: "Joined Sucessfully",
        user: upUser,
        contact: findContact,
      });
    }
  } catch (error) {
    console.log(error);
  }
});
app.post("/user/addContactById", checkAuth, upload.none(), async (req, res) => {
  try {
    const id = req.body.id;
    if (!id) {
      return res.status(404).json({ success: false, mesage: "Please provide id" });
    }
    if (!mongoose.isValidObjectId(id)) {
      return res.status(404).json({ success: false, mesage: "No User found" });
    }
    const recUser = await User.findById(id);

    if (!recUser) {
      return res.status(404).json({ success: false, mesage: "No User found" });
    }
    const curUser = await user.findOne({ fireBaseId: req.user.uid }).populate(userPopulateConfig);

    if (!curUser) {
      return res.status(404).json({ success: false, mesage: "No User found" });
    }
    if (curUser._id.toString() == recUser._id.toString()) {
      return res.status(409).json({
        success: false,
        message: "Cannot add yourself as contact",
      });
    }
    const findContact = await contact
      .findOne({
        contactType: "person", // assuming you want to check for a one-on-one chat
        members: {
          $all: [
            { $elemMatch: { _id: curUser._id } },
            { $elemMatch: { _id: recUser._id } },
          ],
        },
      })
      .populate([
        {
          path: "members._id",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
        },
        {
          path: "admins",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        ,
        {
          path: "removedMembers",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        {
          path: "lastMessage",

          populate: [
            {
              path: "systemMessage.memberId", // Populate memberId ref

              select: "name lastName username profile fireBaseId",
            },
            {
              path: "systemMessage.creatorId", // Populate adderId/creatorId ref

              select: "name lastName username profile fireBaseId",
            },
          ],
        },
      ]);
    if (findContact != null) {
      const userHaveContact = curUser.contacts.some(
        (contact) => contact._id.toString() === findContact._id.toString(),
      );
      if (userHaveContact) {
        return res.status(200).json({
          success: false,
          message: "Contact already added",
          user: curUser,
          contact: findContact,
        });
      } else {
        curUser.contacts.push(findContact._id);
        await curUser.save();
        const upUser = await User.findById(curUser._id).populate(userPopulateConfig);
        return res
          .status(200)
          .json({ success: true, user: upUser, contact: findContact });
      }
    }
    const newContact = await contact.create({
      contactType: "person",
      isGroup: false,
      lastMessageTime: Date.now(),
      members: [
        {
          _id: curUser._id,
        },
        { _id: recUser._id },
      ],
    });
    // const newContact = new contact({
    //   members: [
    //     {
    //       _id: curUser._id,
    //     },
    //     { _id: recUser._id },
    //   ],
    // });
    await newContact.save();
    curUser.contacts.push(newContact._id);
    await curUser.save();
    const newUser = await User.findById(curUser._id).populate(userPopulateConfig);
    const upContact = await contact.findById(newContact._id).populate([
      {
        path: "members._id",
        select:
          "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
      },
      {
        path: "admins",
        select:
          "name lastName username profile fireBaseId phone lastSeen isOnline ",
      },
      {
        path: "removedMembers",
        select:
          "name lastName username profile fireBaseId phone lastSeen isOnline ",
      },
      {
        path: "lastMessage",

        populate: [
          {
            path: "systemMessage.memberId", // Populate memberId ref

            select: "name lastName username profile fireBaseId",
          },
          {
            path: "systemMessage.creatorId", // Populate adderId/creatorId ref

            select: "name lastName username profile fireBaseId",
          },
        ],
      },
      ,
    ]);
    res.status(200).json({ success: true, user: newUser, contact: upContact });
  } catch (error) {
    console.log(error);
  }
});
app.post("/user/addContact", checkAuth, upload.none(), async (req, res) => {


  // Find user by phone
  const findUser = await user.findOne({ phone: req.body.phone });
  if (findUser == null) {
    return res
      .status(404)
      .json({ success: false, message: "No user found with that phone" });
  }

  // Find logged-in user
  const User = await user.findOne({ fireBaseId: req.user.uid }).populate(userPopulateConfig);

  const findContact = await contact.findOne({
    contactType: "person", // assuming you want to check for a one-on-one chat
    members: {
      $all: [
        { $elemMatch: { _id: User._id } },
        { $elemMatch: { _id: findUser._id } },
      ],
    },
  });
  if (findContact != null) {


    const userHaveContact = User.contacts.some(
      (contact) => contact._id.toString() === findContact._id.toString(),
    );
    if (userHaveContact) {
      return res.status(200).json({
        success: false,
        message: "Contact already added",
        user: User,
      });
    } else {
      User.contacts.push(findContact._id);
      await User.save();
      const upUser = await user.findById(User._id).populate(userPopulateConfig);
      return res.status(200).json({ success: true, user: upUser });
    }
  }
  const newContact = new contact({
    lastMessageTime: Date.now(),
    members: [
      {
        _id: findUser._id,
      },
      { _id: User._id },
    ],
  });
  await newContact.save();
  User.contacts.push(newContact._id);
  await User.save();
  const newUser = await user.findById(User._id).populate(userPopulateConfig);

  res.status(200).json({ success: true, user: newUser });
});
app.post("/user/addGroup", checkAuth, upload.none(), async (req, res) => {
  try {
    const user = await User.findOne({ fireBaseId: req.user.uid });
    function getInitials(str) {
      const words = str.trim().split(" ");
      if (words.length > 1) {
        return (words[0][0] + words[1][0]).toUpperCase();
      }
      return words[0][0].toUpperCase();
    }
    let data = req.body;
    let membersWithId = [];
    if (data.members != undefined) {
      membersWithId = data.members.map((member) => ({ _id: member }));
    }

    membersWithId.push({ _id: user._id });
    const members = await User.find(
      { _id: { $in: membersWithId } },
      { fireBaseId: 1, _id: 0 }, // Only fetch fireBaseId field, exclude MongoDB _id if you want
    );

    const firebaseIds = members.map((member) => member.fireBaseId);
    const newGroup = new contact({
      contactType: "group",
      name: data.name,
      isGroup: true,
      members: membersWithId,
      owner: user._id,
      admins: [user._id],
      permissions: {
        addRemoveMembers: [user._id],
        deleteMessages: [user._id],
        editGroupInfo: [user._id],
        banMembers: [user._id],
        addNewAdmins: [user._id],
      },
    });
    if (req.body.image !== undefined) {
      newGroup.details.profile.type = data.profileType;
      newGroup.details.profile.imageUrl = req.body.image.url;
      newGroup.details.profile.initials = null;
      newGroup.details.profile.emoji = null;
      newGroup.details.profile.bgColor = null;
    }
    if (data.profileType == "emoji") {
      newGroup.details.profile.type = data.profileType;
      newGroup.details.profile.emoji = req.body.emoji;
      newGroup.details.profile.bgColor = req.body.color;
      newGroup.details.profile.imageUrl = null;
      newGroup.details.profile.initials = null;
    }
    if (data.profileType == "initials") {
      newGroup.details.profile.type = data.profileType;
      newGroup.details.profile.emoji = null;
      newGroup.details.profile.bgColor = req.body.color;
      newGroup.details.profile.imageUrl = null;
      newGroup.details.profile.initials = getInitials(data.name);
    }
    newGroup.lastMessageTime = Date.now();
    await newGroup.save();
    await User.updateMany(
      { _id: { $in: membersWithId } },
      { $addToSet: { contacts: newGroup._id } },
    );
    // Fetch all users who are members of this group and are online
    const userSockets = [];
    firebaseIds.forEach((firebaseId) => {
      const socketId = onlineUsers.get(firebaseId);
      if (socketId) {
        userSockets.push(socketId);
      }
    });
    const upGroup = await contact.findById(newGroup._id).populate([
      {
        path: "members._id",
        select:
          "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
      },
      {
        path: "admins",
        select:
          "name lastName username profile fireBaseId phone lastSeen isOnline ",
      },
      {
        path: "removedMembers",
        select:
          "name lastName username profile fireBaseId phone lastSeen isOnline ",
      },
      {
        path: "lastMessage",

        populate: [
          {
            path: "systemMessage.memberId", // Populate memberId ref

            select: "name lastName username profile fireBaseId",
          },
          {
            path: "systemMessage.creatorId", // Populate adderId/creatorId ref

            select: "name lastName username profile fireBaseId",
          },
        ],
      },
    ]);

    // Emit the 'groupCreated' event to each online member
    userSockets.forEach((socketId) => {
      io.to(socketId).emit("groupCreated", upGroup);
    });

    return res.status(200).json({ success: true, group: upGroup });
    // User.find({ _id: { $in: membersWithId } }).then((users) => {
    //    // Array of user documents matching the IDs
    // });
  } catch (error) {
    console.log(error);
  }
});
app.post("/user/getdetails", checkAuth, upload.none(), async (req, res) => {
  try {
    const phone = req.body.phone;
    const reqUser = await User.findOne({ fireBaseId: req.user.uid });
    const userData = await User.findOne({ phone: phone }).select(
      "name lastName phone profile",
    );

    if (userData == null) {
      return res
        .status(404)
        .json({ success: false, message: "No user found with that phone" });
    }
    if (reqUser.phone == userData.phone) {
      return res.status(409).json({
        success: false,
        message: "Cannot add yourself as contact",
      });
    }
    return res.status(200).json({ success: true, user: userData });
  } catch (error) {
    console.log(error);
  }
});
app.post(
  "/group/blockUser",
  checkAuth,
  upload.none(),
  checkisOwnerOrAdmin,
  async (req, res) => {
    try {
      const { groupId, userId } = req.body;

      // Single atomic update - FASTEST approach
      const updateResult = await contact
        .findByIdAndUpdate(
          groupId,
          {
            $pull: {
              admins: userId,
              "permissions.addRemoveMembers": userId,
              "permissions.deleteMessages": userId,
              "permissions.banMembers": userId,
              "permissions.editGroupInfo": userId,
              "permissions.addNewAdmins": userId,
              members: { _id: userId },
            },
            $addToSet: {
              removedMembers: userId,
            },
          },
          { new: true }, // Return updated doc
        )
        .populate([
          {
            path: "members._id",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
          },
          {
            path: "admins",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline",
          },
          {
            path: "removedMembers",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline ",
          },
          {
            path: "lastMessage",

            populate: [
              {
                path: "systemMessage.memberId",
                select: "name lastName username profile fireBaseId",
              },
              {
                path: "systemMessage.creatorId",
                select: "name lastName username profile fireBaseId",
              },
            ],
          },
        ]);

      if (!updateResult) {
        return res
          .status(404)
          .json({ success: false, error: "Group not found" });
      }
      const removedUser = await User.findByIdAndUpdate(
        userId,
        {
          $pull: {
            contacts: groupId,
          },
        },
        { new: true },
      ).populate(userPopulateConfig);

      if (!removedUser) {
        return res
          .status(404)
          .json({ success: false, error: "User not found" });
      }

      io.to(removedUser.fireBaseId).emit("userUpdated", removedUser);

      // Extract firebaseIds from populated members (fast array map)
      const reqUser = await User.findOne({ fireBaseId: req.user.uid });
      const newMessage = await chat.create({
        chatType: "label",
        forContact: updateResult._id,
        recievers: updateResult.members.map((m) => m._id._id || m._id),
        seenBy: [reqUser._id],
        delivered: false,
        systemMessage: {
          type: "memberBlocked",
          creatorId: reqUser._id,
          memberId: removedUser._id,
        },
      });
      await newMessage.populate({
        path: "sender systemMessage.creatorId systemMessage.memberId",
        select: "name lastName username profile fireBaseId",
      });
      const group = await contact
        .findByIdAndUpdate(
          updateResult._id,
          {
            lastMessageTime: newMessage.time,
            lastMessage: newMessage._id,
          },
          { new: true }, // Return updated doc
        )
        .populate([
          {
            path: "members._id",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
          },
          {
            path: "admins",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline",
          },
          {
            path: "removedMembers",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline ",
          },
          {
            path: "lastMessage",

            populate: [
              {
                path: "systemMessage.memberId",
                select: "name lastName username profile fireBaseId",
              },
              {
                path: "systemMessage.creatorId",
                select: "name lastName username profile fireBaseId",
              },
            ],
          },
        ]);
      const memberFirebaseIds = group.members.map((m) => m._id.fireBaseId); // Populated! Works

      // Emit to online members only (no extra DB query)
      memberFirebaseIds.forEach((firebaseId) => {
        io.to(firebaseId).emit("adminsUpdated", group);
        io.to(firebaseId).emit("receiveMessage", newMessage, {
          id: group._id,
        });
      });

      res.status(200).json({ success: true, data: group });
    } catch (error) {
      console.error("Dismiss admin error:", error);
      res.status(500).json({ success: false, error: error.message });
    }
  },
);
app.post(
  "/group/unblockUser",
  checkAuth,
  upload.none(),
  checkisOwnerOrAdmin,
  async (req, res) => {
    try {
      const { groupId, userId } = req.body;

      // Single atomic update - FASTEST approach
      const updateResult = await contact
        .findByIdAndUpdate(
          groupId,
          {
            $pull: {
              removedMembers: userId,
            },
            $addToSet: {
              members: {
                _id: new mongoose.Types.ObjectId(userId),
                unread: 0,
              },
            },
          },
          { new: true }, // Return updated doc
        )
        .populate([
          {
            path: "members._id",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
          },
          {
            path: "admins",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline",
          },
          {
            path: "removedMembers",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline ",
          },
          {
            path: "lastMessage",

            populate: [
              {
                path: "systemMessage.memberId",
                select: "name lastName username profile fireBaseId",
              },
              {
                path: "systemMessage.creatorId",
                select: "name lastName username profile fireBaseId",
              },
            ],
          },
        ]);

      if (!updateResult) {
        return res
          .status(404)
          .json({ success: false, error: "Group not found" });
      }
      const addedUser = await User.findByIdAndUpdate(
        userId,
        {
          $addToSet: {
            contacts: groupId,
          },
        },
        { new: true },
      ).populate(userPopulateConfig);

      if (!addedUser) {
        return res
          .status(404)
          .json({ success: false, error: "User not found" });
      }

      io.to(addedUser.fireBaseId).emit("userUpdated", addedUser);

      // Extract firebaseIds from populated members (fast array map)
      const reqUser = await User.findOne({ fireBaseId: req.user.uid });
      const newMessage = await chat.create({
        chatType: "label",
        forContact: updateResult._id,
        recievers: updateResult.members.map((m) => m._id._id || m._id),
        seenBy: [reqUser._id],
        delivered: false,
        systemMessage: {
          type: "memberUnBlocked",
          creatorId: reqUser._id,
          memberId: addedUser._id,
        },
      });
      await newMessage.populate({
        path: "sender systemMessage.creatorId systemMessage.memberId",
        select: "name lastName username profile fireBaseId",
      });
      const group = await contact
        .findByIdAndUpdate(
          updateResult._id,
          {
            lastMessageTime: newMessage.time,
            lastMessage: newMessage._id,
          },
          { new: true }, // Return updated doc
        )
        .populate([
          {
            path: "members._id",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
          },
          {
            path: "admins",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline",
          },
          {
            path: "removedMembers",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline ",
          },
          {
            path: "lastMessage",

            populate: [
              {
                path: "systemMessage.memberId",
                select: "name lastName username profile fireBaseId",
              },
              {
                path: "systemMessage.creatorId",
                select: "name lastName username profile fireBaseId",
              },
            ],
          },
        ]);
      const memberFirebaseIds = group.members.map((m) => m._id.fireBaseId); // Populated! Works

      // Emit to online members only (no extra DB query)
      memberFirebaseIds.forEach((firebaseId) => {
        io.to(firebaseId).emit("adminsUpdated", group);
        io.to(firebaseId).emit("receiveMessage", newMessage, {
          id: group._id,
        });
      });

      res.status(200).json({ success: true, data: group });
    } catch (error) {
      console.error("Dismiss admin error:", error);
      res.status(500).json({ success: false, error: error.message });
    }
  },
);
app.post(
  "/group/removeUser",
  checkAuth,
  upload.none(),
  checkisOwnerOrAdmin,
  async (req, res) => {
    try {
      const { groupId, userId } = req.body;

      // Single atomic update - FASTEST approach
      const updateResult = await contact
        .findByIdAndUpdate(
          groupId,
          {
            $pull: {
              admins: userId,
              "permissions.addRemoveMembers": userId,
              "permissions.deleteMessages": userId,
              "permissions.pinMessages": userId,
              "permissions.changeInfo": userId,
              "permissions.inviteUsers": userId,
              members: { _id: userId },
            },
          },
          { new: true }, // Return updated doc
        )
        .populate([
          {
            path: "members._id",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
          },
          {
            path: "admins",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline",
          },
          {
            path: "removedMembers",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline ",
          },
          {
            path: "lastMessage",

            populate: [
              {
                path: "systemMessage.memberId",
                select: "name lastName username profile fireBaseId",
              },
              {
                path: "systemMessage.creatorId",
                select: "name lastName username profile fireBaseId",
              },
            ],
          },
        ]);

      if (!updateResult) {
        return res
          .status(404)
          .json({ success: false, error: "Group not found" });
      }
      const removedUser = await User.findByIdAndUpdate(
        userId,
        {
          $pull: {
            contacts: groupId,
          },
        },
        { new: true },
      ).populate(userPopulateConfig);

      if (!removedUser) {
        return res
          .status(404)
          .json({ success: false, error: "User not found" });
      }

      io.to(removedUser.fireBaseId).emit("userUpdated", removedUser);
      const reqUser = await User.findOne({ fireBaseId: req.user.uid });
      const newMessage = await chat.create({
        chatType: "label",
        forContact: updateResult._id,
        recievers: updateResult.members.map((m) => m._id._id || m._id),
        seenBy: [reqUser._id],
        delivered: false,
        systemMessage: {
          type: "memberRemoved",
          creatorId: reqUser._id,
          memberId: removedUser._id,
        },
      });
      await newMessage.populate({
        path: "sender systemMessage.creatorId systemMessage.memberId",
        select: "name lastName username profile fireBaseId",
      });
      const group = await contact
        .findByIdAndUpdate(
          updateResult._id,
          {
            lastMessageTime: newMessage.time,
            lastMessage: newMessage._id,
          },
          { new: true },
        )
        .populate([
          {
            path: "members._id",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
          },
          {
            path: "admins",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline",
          },
          {
            path: "removedMembers",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline ",
          },
          {
            path: "lastMessage",

            populate: [
              {
                path: "systemMessage.memberId",
                select: "name lastName username profile fireBaseId",
              },
              {
                path: "systemMessage.creatorId",
                select: "name lastName username profile fireBaseId",
              },
            ],
          },
        ]);
      // Extract firebaseIds from populated members (fast array map)

      const memberFirebaseIds = group.members.map((m) => m._id.fireBaseId); // Populated! Works


      // Emit to online members only (no extra DB query)
      memberFirebaseIds.forEach((firebaseId) => {
        io.to(firebaseId).emit("adminsUpdated", group);

        io.to(firebaseId).emit("receiveMessage", newMessage, {
          id: group._id,
        });
      });

      res.status(200).json({ success: true, data: group });
    } catch (error) {
      console.error("Dismiss admin error:", error);
      res.status(500).json({ success: false, error: error.message });
    }
  },
);

app.post("/group/join-again", checkAuth, upload.none(), async (req, res) => {
  try {
    const { groupId } = req.body;
    if (!groupId) {
      return res.status(400).json({ success: false, message: "groupId is required" });
    }
    const reqUser = await User.findOne({ fireBaseId: req.user.uid });
    if (!reqUser) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    const group = await contact.findById(groupId);
    if (!group) {
      return res.status(404).json({ success: false, message: "Group not found" });
    }
    if (group.owner.toString() !== reqUser._id.toString()) {
      return res.status(403).json({ success: false, message: "You are not the owner of this group" });
    }

    await User.findByIdAndUpdate(reqUser._id, {
      $addToSet: { contacts: group._id }
    });

    const updatedGroup = await contact.findByIdAndUpdate(
      group._id,
      {
        $addToSet: {
          members: { _id: reqUser._id, unread: 0 },
          admins: reqUser._id,
          "permissions.addRemoveMembers": reqUser._id,
          "permissions.deleteMessages": reqUser._id,
          "permissions.editGroupInfo": reqUser._id,
          "permissions.banMembers": reqUser._id,
          "permissions.addNewAdmins": reqUser._id,
        }
      },
      { new: true }
    ).populate(groupPopulateConfig);

    const io = req.app.get("io");
    const upUser = await User.findById(reqUser._id).populate(userPopulateConfig);
    io.to(upUser.fireBaseId).emit("contactAdded", updatedGroup);

    res.status(200).json({
      success: true,
      message: "Rejoined group successfully",
      user: upUser,
      contact: updatedGroup
    });
  } catch (error) {
    console.error("Error rejoining group:", error);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.post("/group/leaveGroup", checkAuth, upload.none(), async (req, res) => {
  try {
    const { groupId } = req.body;
    const removedUser = await User.findOneAndUpdate(
      { fireBaseId: req.user.uid },
      {
        $pull: {
          contacts: groupId,
        },
      },
      { new: true },
    ).populate(userPopulateConfig);

    if (!removedUser) {
      return res.status(404).json({ success: false, error: "User not found" });
    }
    // Single atomic update - FASTEST approach
    const updateResult = await contact
      .findByIdAndUpdate(
        groupId,
        {
          $pull: {
            admins: removedUser._id,
            "permissions.addRemoveMembers": removedUser._id,
            "permissions.deleteMessages": removedUser._id,
            "permissions.pinMessages": removedUser._id,
            "permissions.changeInfo": removedUser._id,
            "permissions.inviteUsers": removedUser._id,
            members: { _id: removedUser._id },
          },
        },
        { new: true }, // Return updated doc
      )
      .populate([
        {
          path: "members._id",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
        },
        {
          path: "admins",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline",
        },
        {
          path: "removedMembers",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        {
          path: "lastMessage",

          populate: [
            {
              path: "systemMessage.memberId",
              select: "name lastName username profile fireBaseId",
            },
            {
              path: "systemMessage.creatorId",
              select: "name lastName username profile fireBaseId",
            },
          ],
        },
      ]);

    if (!updateResult) {
      return res.status(404).json({ success: false, error: "Group not found" });
    }

    io.to(removedUser.fireBaseId).emit("userUpdated", removedUser);
    const newMessage = await chat.create({
      chatType: "label",
      forContact: updateResult._id,
      recievers: updateResult.members.map((m) => m._id._id || m._id),
      delivered: false,
      systemMessage: {
        type: "memberLeft",
        creatorId: removedUser._id,
      },
    });
    await newMessage.populate({
      path: "sender systemMessage.creatorId systemMessage.memberId",
      select: "name lastName username profile fireBaseId",
    });
    const group = await contact
      .findByIdAndUpdate(
        updateResult._id,
        {
          lastMessageTime: newMessage.time,
          lastMessage: newMessage._id,
        },
        { new: true },
      )
      .populate([
        {
          path: "members._id",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
        },
        {
          path: "admins",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline",
        },
        {
          path: "removedMembers",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        {
          path: "lastMessage",

          populate: [
            {
              path: "systemMessage.memberId",
              select: "name lastName username profile fireBaseId",
            },
            {
              path: "systemMessage.creatorId",
              select: "name lastName username profile fireBaseId",
            },
          ],
        },
      ]);
    // Extract firebaseIds from populated members (fast array map)

    const memberFirebaseIds = group.members.map((m) => m._id.fireBaseId); // Populated! Works


    // Emit to online members only (no extra DB query)
    memberFirebaseIds.forEach((firebaseId) => {
      io.to(firebaseId).emit("adminsUpdated", group);

      io.to(firebaseId).emit("receiveMessage", newMessage, {
        id: group._id,
      });
    });

    res.status(200).json({ success: true, data: group });
  } catch (error) {
    console.error("Dismiss admin error:", error);
    res.status(500).json({ success: false, error: error.message });
  }
});
app.post(
  "/group/createGroup",
  checkAuth,
  upload.single("file"),
  FileUpload,
  async (req, res) => {
    try {
      log(req.body);
      const { profileType, color, name } = req.body;
      const reqUser = await user.findOne({ fireBaseId: req.user.uid });
      const newGroup = await contact.create({
        contactType: "group",
        membersPermissions: {
          sendMedia: true,
          sendFiles: true,
          sendPhotos: true,
          sendVideos: true,
          sendMesseges: true,
          sendLocation: true,
        },
        name: name,
        isGroup: true,
        owner: reqUser._id,
        admins: [reqUser._id],
        permissions: {
          addRemoveMembers: [reqUser._id],
          deleteMessages: [reqUser._id],
          editGroupInfo: [reqUser._id],
          banMembers: [reqUser._id],
          addNewAdmins: [reqUser._id],
        },
        details: {
          profile: {
            type: profileType,
            imageUrl:
              profileType == "image" && req.body.image !== undefined
                ? req.body.image.url
                : null,
            emoji:
              profileType == "emoji" && req.body.emoji !== undefined
                ? req.body.emoji
                : null,
            initials:
              profileType == "initials" && req.body.name !== undefined
                ? getFirstLastInitials(name)
                : null,
            bgColor:
              (profileType == "initials" || profileType == "emoji") &&
                req.body.color !== undefined
                ? req.body.color
                : null,
          },
        },
      });
      if (req.body?.members) {
        const membersWithUnread = req.body.members.map((member) => ({
          _id: member,
          unread: 0,
        }));
        membersWithUnread.push({ _id: reqUser._id.toString(), unread: 0 });
        newGroup.members = membersWithUnread;
        await newGroup.save();
      } else {
        newGroup.members = { _id: reqUser._id.toString(), unread: 0 };
        await newGroup.save();
      }
      await newGroup.save();
      const upGroup = await contact.findById(newGroup._id).populate([
        {
          path: "members._id",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
        },
        {
          path: "admins",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline",
        },
        {
          path: "removedMembers",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        {
          path: "lastMessage",

          populate: [
            {
              path: "systemMessage.memberId", // Populate memberId ref

              select: "name lastName username profile fireBaseId",
            },
            {
              path: "systemMessage.creatorId", // Populate adderId/creatorId ref

              select: "name lastName username profile fireBaseId",
            },
          ],
        },
      ]);
      const allMemberIds = upGroup.members.map((m) => m._id._id || m._id);
      await user.updateMany(
        { _id: { $in: allMemberIds } },
        { $push: { contacts: newGroup._id } },
      );
      const newMessage = await chat.create({
        chatType: "label",
        forContact: newGroup._id,
        recievers: upGroup.members.map((m) => m._id._id || m._id),
        seenBy: [reqUser._id],
        delivered: false,
        systemMessage: {
          type: "groupCreated",
          creatorId: reqUser._id,
        },
      });
      await newMessage.populate({
        path: "sender systemMessage.creatorId systemMessage.memberId",
        select: "name lastName username profile fireBaseId",
      });
      const memberFirebaseIds = upGroup.members
        .map((m) => m._id.fireBaseId)
        .filter((id) => id.toString() !== reqUser.fireBaseId);
      const latestGroup = await contact
        .findByIdAndUpdate(
          upGroup._id,
          {
            lastMessageTime: Date.now(),
            lastMessage: newMessage._id,
          },
          { new: true },
        )
        .populate([
          {
            path: "members._id",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
          },
          {
            path: "admins",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline",
          },
          {
            path: "removedMembers",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline ",
          },
          {
            path: "lastMessage",

            populate: [
              {
                path: "systemMessage.memberId",
                select: "name lastName username profile fireBaseId",
              },
              {
                path: "systemMessage.creatorId",
                select: "name lastName username profile fireBaseId",
              },
            ],
          },
        ]);
      memberFirebaseIds.forEach(async (firebaseId) => {
        io.to(firebaseId).emit("groupCreated", latestGroup);
        io.to(firebaseId).emit("receiveMessage", newMessage, {
          id: latestGroup._id,
        });
      });

      io.to(reqUser.fireBaseId).emit("messageCreted", newMessage, {
        id: latestGroup._id,
      });
      newMessage.delivered = true;
      await newMessage.populate({
        path: "sender systemMessage.creatorId systemMessage.memberId",
        select: "name lastName username profile fireBaseId",
      });
      res.status(200).json({ success: true, data: latestGroup });
    } catch (error) {
      console.log(error);
      res.status(400).json({ success: false, error });
    }
  },
);
app.post(
  "/group/updateGroupInfo",
  checkAuth,
  upload.single("file"),
  FileUpload,
  isChangeAllowed,
  async (req, res) => {
    try {


      const group = await contact.findById(req.body.groupId);
      if (!group) {
        return res.status(404).json({ message: "Group not found" });
      }
      const updateData = {
        name: "",
        details: {
          profile: {
            type: null,
            imageUrl: null,
            emoji: null,
            initials: null,
            bgColor: null,
          },
        },
      };
      updateData.name = req.body.name;

      if (req.body.image !== undefined) {
        updateData.details.profile.imageUrl = req.body.image.url;
        updateData.details.profile.type = "image";
      } else if (req.body.emoji !== undefined) {
        updateData.details.profile.emoji = req.body.emoji;
        updateData.details.profile.bgColor = req.body.color;
        updateData.details.profile.type = "emoji";
      } else {
        if (group.details.profile.type == "initials") {
          updateData.details.profile.bgColor = req.body.color;
          updateData.details.profile.initials = getFirstLastInitials(
            req.body.name,
          );
          updateData.details.profile.type = "initials";

        } else {
          updateData.details.profile.bgColor = group.details.profile.bgColor;
          updateData.details.profile.initials = group.details.profile.initials;
          updateData.details.profile.emoji = group.details.profile.emoji;
          updateData.details.profile.imageUrl = group.details.profile.imageUrl;
          updateData.details.profile.type = group.details.profile.type;
        }

      }

      const updatedResult = await contact
        .findByIdAndUpdate(
          req.body.groupId,
          { $set: updateData },
          { new: true },
        )
        .populate([
          {
            path: "members._id",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
          },
          {
            path: "admins",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline",
          },
          {
            path: "removedMembers",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline ",
          },
          {
            path: "lastMessage",

            populate: [
              {
                path: "systemMessage.memberId",
                select: "name lastName username profile fireBaseId",
              },
              {
                path: "systemMessage.creatorId",
                select: "name lastName username profile fireBaseId",
              },
            ],
          },
        ]);
      if (!updatedResult) {
        res.status(404).json({
          success: false,
          mesage: "group not found",
        });
      }
      const memberFirebaseIds = updatedResult.members.map(
        (m) => m._id.fireBaseId,
      );
      memberFirebaseIds.forEach((firebaseId) => {
        io.to(firebaseId).emit("adminsUpdated", updatedResult);
      });
      res.status(200).json({ success: true, data: updatedResult });
    } catch (error) {
      console.log(error);
    }
  },
);
app.post(
  "/group/deleteGroup",
  checkAuth,
  upload.none(),
  checkisOwner,

  async (req, res) => {
    try {
      const { groupId, deleteForAll } = req.body;
      const group = await contact.findById(groupId);
      if (!group) {
        return res
          .status(404)
          .json({ success: false, error: "Group not found" });
      }

      const reqUser = await User.findOne({ fireBaseId: req.user.uid });
      const deleteForBoth = deleteForAll === 'true' || deleteForAll === true;

      const io = req.app.get('io');

      if (deleteForBoth) {
        // Delete all messages in the group
        await chat.deleteMany({ forContact: groupId });

        // Pull group ID from all members' contacts lists
        const memberIds = group.members.map((m) => m._id);
        await User.updateMany(
          { _id: { $in: memberIds } },
          { $pull: { contacts: groupId } }
        );

        // Delete the group document itself
        await contact.findByIdAndDelete(groupId);

        // Emit socket updates to all online members
        const UserData = await User.find({ _id: { $in: memberIds } });
        const memberFirebaseIds = UserData.map((m) => m.fireBaseId);

        memberFirebaseIds.forEach(async (firebaseId) => {
          const userData = await User.findOne({
            fireBaseId: firebaseId,
          }).populate(userPopulateConfig);
          io.to(firebaseId).emit("userUpdated", userData);
        });
      } else {
        // Only pull group ID from owner's contacts list
        await User.findByIdAndUpdate(reqUser._id, {
          $pull: { contacts: groupId }
        });

        // Pull owner from group members & admins list
        await contact.findByIdAndUpdate(groupId, {
          $pull: {
            members: { _id: reqUser._id },
            admins: reqUser._id
          }
        });

        // Emit updated group event to remaining members
        const updatedGroup = await contact.findById(groupId).populate(groupPopulateConfig);
        if (updatedGroup) {
          const remainingFirebaseIds = updatedGroup.members.map((m) => m._id.fireBaseId);
          remainingFirebaseIds.forEach((firebaseId) => {
            io.to(firebaseId).emit("adminsUpdated", updatedGroup);
          });
        }
      }

      const userData = await User.findOne({
        fireBaseId: req.user.uid,
      }).populate(userPopulateConfig);
      res.status(200).json({ success: true, data: userData });
    } catch (error) {
      console.error("Delete group error:", error);
      res.status(500).json({ success: false, error: error.message });
    }
  },
);
app.post(
  "/group/changepermissions",
  checkAuth,
  upload.none(),
  checkisOwnerOrAdmin,
  async (req, res) => {
    try {
      const { groupId, userId, fieldName, value } = req.body;
      const reqUser = await user.findOne({ fireBaseId: req.user.uid });
      // ✅ Validate input
      if (!groupId || !userId || !fieldName || value === undefined) {
        return res
          .status(400)
          .json({ success: false, error: "Missing required fields" });
      }

      const group = await contact.findById(groupId);
      if (!group) {
        return res
          .status(404)
          .json({ success: false, error: "Group not found" });
      }

      // ✅ Fix field mapping (frontend sends deleteMessege → backend deleteMessages)
      const actualFieldName =
        fieldName === "deleteMessege" ? "deleteMessages" : fieldName;

      const fieldData = group.permissions[actualFieldName];
      const haveId = fieldData.includes(userId);



      if (value === "true") {
        if (!haveId) {
          group.permissions[actualFieldName].push(userId);
        }
      } else {
        if (haveId) {
          group.permissions[actualFieldName].pull(userId);
        }
      }

      await group.save();

      const upGroup = await contact.findById(group._id).populate([
        {
          path: "members._id",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
        },
        {
          path: "admins",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        ,
        {
          path: "removedMembers",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        {
          path: "lastMessage",

          populate: [
            {
              path: "systemMessage.memberId", // Populate memberId ref

              select: "name lastName username profile fireBaseId",
            },
            {
              path: "systemMessage.creatorId", // Populate adderId/creatorId ref

              select: "name lastName username profile fireBaseId",
            },
          ],
        },
      ]);
      const membersIds = group.members.map((member) => member._id);

      const recievers = await User.find({
        _id: { $in: membersIds },
      });



      for (const receiver of recievers) {
        const receiverSocketId = onlineUsers.get(receiver.fireBaseId);

        receiverSocketId;

        io.to(receiver.fireBaseId).emit("permissionUpdated", upGroup);
      }
      res.status(200).json({ success: true, data: upGroup });
    } catch (error) {
      console.error("Error:", error);
      res.status(500).json({ success: false, error: error.message });
    }
  },
);

app.post(
  "/group/toggle-approval",
  checkAuth,
  upload.none(),
  async (req, res) => {
    try {
      const { groupId, requiresApproval } = req.body;
      const contactItem = await contact.findById(groupId);
      if (!contactItem) {
        return res.status(404).json({ success: false, error: "Group not found" });
      }
      const isReqApproval = requiresApproval === "true" || requiresApproval === true;
      const updated = await contact.findByIdAndUpdate(
        groupId,
        { $set: { requiresApproval: isReqApproval } },
        { new: true }
      ).populate([
        {
          path: "members._id",
          select: "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
        },
        {
          path: "admins",
          select: "name lastName username profile fireBaseId phone lastSeen isOnline",
        },
        {
          path: "removedMembers",
          select: "name lastName username profile fireBaseId phone lastSeen isOnline",
        },
      ]);

      const membersIds = updated.members.map((member) => member._id?._id || member._id);
      const recievers = await user.find({ _id: { $in: membersIds } });
      for (const receiver of recievers) {
        io.to(receiver.fireBaseId).emit("permissionUpdated", updated);
      }

      res.status(200).json({ success: true, data: updated });
    } catch (error) {
      console.error("Error:", error);
      res.status(500).json({ success: false, error: error.message });
    }
  },
);
app.post(
  "/group/updatePermissions",
  checkAuth,
  upload.none(),
  checkisOwnerOrAdmin,
  async (req, res) => {
    try {
      const { groupId, fieldName, value } = req.body;
      const reqUser = await user.findOne({ fireBaseId: req.user.uid });
      // ✅ Validate input
      if (!groupId || !fieldName || value === undefined) {
        return res
          .status(400)
          .json({ success: false, error: "Missing required fields" });
      }

      const group = await contact.findById(groupId);
      if (!group) {
        return res
          .status(404)
          .json({ success: false, error: "Group not found" });
      }




      if (fieldName == "sendMedia") {
        if (value === "true") {


          group.membersPermissions.sendMedia = true;
          group.membersPermissions.sendPhotos = true;
          group.membersPermissions.sendVideos = true;
          group.membersPermissions.sendFiles = true;
        } else {

          group.membersPermissions.sendMedia = false;
          group.membersPermissions.sendPhotos = false;
          group.membersPermissions.sendVideos = false;
          group.membersPermissions.sendFiles = false;
        }
      } else if (
        fieldName == "sendPhotos" ||
        fieldName == "sendVideos" ||
        fieldName == "sendFiles"
      ) {
        if (value === "true") {
          group.membersPermissions.sendMedia = true;
          group.membersPermissions[fieldName] = true;
        } else {
          const mediaKeys = ["sendPhotos", "sendVideos", "sendFiles"];

          // 2. Filter the keys to see which ones are TRUE in your state

          group.membersPermissions[fieldName] = false;
          const activeCount = mediaKeys.filter(
            (key) => group.membersPermissions[key],
          ).length;

          if (activeCount === 0) {
            group.membersPermissions.sendMedia = false;
          }
        }
      } else {
        group.membersPermissions[fieldName] = value;
      }
      await group.save();

      const upGroup = await contact.findById(group._id).populate([
        {
          path: "members._id",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
        },
        {
          path: "admins",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        ,
        {
          path: "removedMembers",
          select:
            "name lastName username profile fireBaseId phone lastSeen isOnline ",
        },
        {
          path: "lastMessage",

          populate: [
            {
              path: "systemMessage.memberId", // Populate memberId ref

              select: "name lastName username profile fireBaseId",
            },
            {
              path: "systemMessage.creatorId", // Populate adderId/creatorId ref

              select: "name lastName username profile fireBaseId",
            },
          ],
        },
      ]);

      const membersIds = group.members.map((member) => member._id);

      const recievers = await User.find({
        _id: { $in: membersIds },
      });

      for (const receiver of recievers) {
        io.to(receiver.fireBaseId).emit("MemberPermissionUpdated", upGroup);
      }
      res.status(200).json({ success: true, data: upGroup });
    } catch (error) {
      console.error("Error:", error);
      res.status(500).json({ success: false, error: error.message });
    }
  },
);
app.post(
  "/group/dismissAdmin",
  checkAuth,
  upload.none(),
  checkisOwnerOrAdmin,
  async (req, res) => {
    try {
      const { groupId, userId } = req.body;

      // Single atomic update - FASTEST approach
      const updateResult = await contact
        .findByIdAndUpdate(
          groupId,
          {
            $pull: {
              admins: userId,
              "permissions.addRemoveMembers": userId,
              "permissions.deleteMessages": userId,
              "permissions.banMembers": userId,
              "permissions.editGroupInfo": userId,
              "permissions.addNewAdmins": userId,
            },
          },
          { new: true }, // Return updated doc
        )
        .populate([
          {
            path: "members._id",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline latestMessage unread",
          },
          {
            path: "admins",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline",
          },
          {
            path: "removedMembers",
            select:
              "name lastName username profile fireBaseId phone lastSeen isOnline ",
          },
          {
            path: "lastMessage",

            populate: [
              {
                path: "systemMessage.memberId",
                select: "name lastName username profile fireBaseId",
              },
              {
                path: "systemMessage.creatorId",
                select: "name lastName username profile fireBaseId",
              },
            ],
          },
        ]);

      if (!updateResult) {
        return res
          .status(404)
          .json({ success: false, error: "Group not found" });
      }

      // Extract firebaseIds from populated members (fast array map)
      const reqUser = await User.findOne({ fireBaseId: req.user.uid });
      const memberFirebaseIds = updateResult.members.map(
        (m) => m._id.fireBaseId,
      ); // Populated! Works

      // Emit to online members only (no extra DB query)
      memberFirebaseIds.forEach((firebaseId) => {
        const socketId = onlineUsers.get(firebaseId);

        io.to(firebaseId).emit("adminsUpdated", updateResult);
      });

      res.status(200).json({ success: true, data: updateResult });
    } catch (error) {
      console.error("Dismiss admin error:", error);
      res.status(500).json({ success: false, error: error.message });
    }
  },
);

app.post(
  "/group/addAdmin",
  checkAuth,
  upload.none(),
  checkisOwnerOrAdmin,
  async (req, res) => {
    try {
      const { groupId, userId } = req.body;

      const reqUser = await User.findOne({ fireBaseId: req.user.uid });

      // Single atomic $addToSet - adds only if missing, super fast
      const upGroup = await contact
        .findByIdAndUpdate(
          groupId,
          {
            $addToSet: {
              admins: userId,
              "permissions.addRemoveMembers": userId,
              "permissions.deleteMessages": userId,
              "permissions.banMembers": userId,
              "permissions.editGroupInfo": userId,
              "permissions.addNewAdmins": userId,
            },
          },
          { new: true },
        )
        .populate(groupPopulateConfig);

      if (!upGroup) {
        return res
          .status(404)
          .json({ success: false, error: "Group not found" });
      }

      // Fast emit using populated firebaseIds
      const memberFirebaseIds = upGroup.members.map((m) => m._id.fireBaseId);

      memberFirebaseIds.forEach((firebaseId) => {
        const socketId = onlineUsers.get(firebaseId);

        io.to(firebaseId).emit("adminsUpdated", upGroup);
      });

      const adminData = upGroup.admins.find(
        (admin) => admin._id.toString() === userId,
      );
      res.status(200).json({ success: true, data: upGroup, adminData });
    } catch (error) {
      console.error("Add admin error:", error);
      res.status(500).json({ success: false, error: error.message });
    }
  },
);

app.get("/api/mapbox-route", async (req, res) => {
  try {
    const { startLng, startLat, endLng, endLat, token } = req.query;
    if (!startLng || !startLat || !endLng || !endLat) {
      return res.status(400).json({ error: "Missing required query parameters" });
    }
    if (token) {
      const response = await fetch(`https://api.mapbox.com/directions/v5/mapbox/driving/${startLng},${startLat};${endLng},${endLat}?geometries=geojson&alternatives=true&access_token=${token}`);
      if (response.ok) {
        const data = await response.json();
        return res.json(data);
      }
    }
    // Fallback OSRM public router
    const osrmRes = await fetch(`https://router.project-osrm.org/route/v1/driving/${startLng},${startLat};${endLng},${endLat}?geometries=geojson&overview=full&alternatives=true`);
    if (osrmRes.ok) {
      const osrmData = await osrmRes.json();
      return res.json(osrmData);
    }
    res.status(500).json({ error: "Could not fetch directions" });
  } catch (err) {
    console.error("Mapbox Route Proxy Error:", err.message);
    res.status(500).json({ error: "Proxy error" });
  }
});

app.get("/api/mapbox-search", async (req, res) => {
  try {
    const { query, token } = req.query;
    if (!query) {
      return res.status(400).json({ error: "Missing required query parameter" });
    }
    if (token) {
      const response = await fetch(`https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(query)}.json?access_token=${token}`);
      if (response.ok) {
        const data = await response.json();
        const locations = (data.features || []).map(feat => ({
          placeName: feat.text || feat.place_name,
          placeAddress: feat.place_name,
          longitude: feat.center ? feat.center[0] : null,
          latitude: feat.center ? feat.center[1] : null
        }));
        return res.json({ suggestedLocations: locations });
      }
    }
    // Fallback search using OpenStreetMap Nominatim
    const nomRes = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=5`, {
      headers: { "User-Agent": "LinklyApp/1.0" }
    });
    const nomData = await nomRes.json();
    res.json({ suggestedLocations: nomData.map(item => ({ placeName: item.display_name.split(',')[0], placeAddress: item.display_name, latitude: parseFloat(item.lat), longitude: parseFloat(item.lon) })) });
  } catch (err) {
    console.error("Mapbox Search Error:", err.message);
    res.status(500).json({ error: "Search error" });
  }
});

app.get("/api/mapbox-revgeocode", async (req, res) => {
  try {
    const { lat, lng, token } = req.query;
    if (!lat || !lng) {
      return res.status(400).json({ error: "Missing required query parameters" });
    }
    if (token) {
      const response = await fetch(`https://api.mapbox.com/geocoding/v5/mapbox.places/${lng},${lat}.json?access_token=${token}`);
      if (response.ok) {
        const data = await response.json();
        if (data.features && data.features.length > 0) {
          return res.json({ address: data.features[0].place_name });
        }
      }
    }
    // Fallback reverse geocode using Nominatim
    const nomRes = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`, {
      headers: { "User-Agent": "LinklyApp/1.0" }
    });
    const nomData = await nomRes.json();
    res.json({ address: nomData.display_name || `Location (${parseFloat(lat).toFixed(4)}, ${parseFloat(lng).toFixed(4)})` });
  } catch (err) {
    console.error("Mapbox RevGeocode Error:", err.message);
    res.status(500).json({ error: "RevGeocode error" });
  }
});

app.get("/api/mappls-route", async (req, res) => {
  try {
    const { startLng, startLat, endLng, endLat, token } = req.query;
    if (!startLng || !startLat || !endLng || !endLat || !token) {
      return res.status(400).json({ error: "Missing required query parameters" });
    }
    const response = await fetch(`https://route.mappls.com/route/direction/route_adv/driving/${startLng},${startLat};${endLng},${endLat}?geometries=geojson&alternatives=true&access_token=${token}`);
    if (!response.ok) {
      throw new Error("Mappls API Error");
    }
    const data = await response.json();
    res.json(data);
  } catch (err) {
    console.error("Mappls Proxy Error:", err.message);
    res.status(500).json({ error: "Proxy error" });
  }
});

app.get("/api/mappls-search", async (req, res) => {
  try {
    const { query, token } = req.query;
    if (!query || !token) {
      return res.status(400).json({ error: "Missing required query parameters" });
    }
    const response = await fetch(`https://atlas.mappls.com/api/places/search/json?query=${encodeURIComponent(query)}&access_token=${token}`);
    if (response.ok) {
      const data = await response.json();
      return res.json(data);
    }
    // Fallback search using OpenStreetMap Nominatim if needed
    const nomRes = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=5`, {
      headers: { "User-Agent": "LinklyApp/1.0" }
    });
    const nomData = await nomRes.json();
    res.json({ suggestedLocations: nomData.map(item => ({ placeName: item.display_name.split(',')[0], placeAddress: item.display_name, latitude: parseFloat(item.lat), longitude: parseFloat(item.lon) })) });
  } catch (err) {
    console.error("Mappls Search Error:", err.message);
    res.status(500).json({ error: "Search error" });
  }
});

app.get("/api/mappls-revgeocode", async (req, res) => {
  try {
    const { lat, lng, token } = req.query;
    if (!lat || !lng || !token) {
      return res.status(400).json({ error: "Missing required query parameters" });
    }
    const response = await fetch(`https://apis.mappls.com/advancedmaps/v1/${token}/rev_geocode?lat=${lat}&lng=${lng}`);
    if (response.ok) {
      const data = await response.json();
      if (data.results && data.results.length > 0) {
        return res.json({ address: data.results[0].formatted_address || data.results[0].subLocality || data.results[0].locality });
      }
    }
    // Fallback reverse geocode using Nominatim
    const nomRes = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`, {
      headers: { "User-Agent": "LinklyApp/1.0" }
    });
    const nomData = await nomRes.json();
    res.json({ address: nomData.display_name || `Location (${parseFloat(lat).toFixed(4)}, ${parseFloat(lng).toFixed(4)})` });
  } catch (err) {
    console.error("Mappls RevGeocode Error:", err.message);
    res.status(500).json({ error: "RevGeocode error" });
  }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {

});
